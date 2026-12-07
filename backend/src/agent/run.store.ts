import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { AgentRunResult } from './agent.service.js';
import { RunAgentDto } from './dto/run-agent.dto.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PREFIX = 'run-';
const INPUT_PREVIEW_CHARS = 120;

// The request as asked, not as resolved. `result` carries the resolved
// selection, but a failed run has no result and still has to say what it was
// asked to do.
export interface StoredRunRequest {
  input: string;
  model?: string;
  tools?: string[];
  skills?: string[];
  memories?: string[];
}

export interface StoredRun {
  id: string;
  createdAt: string;
  request: StoredRunRequest;
  result: AgentRunResult | null;
  error: { statusCode: number; message: string } | null;
}

export interface StoredRunIndexEntry {
  id: string;
  createdAt: string;
  // Enough to recognise a run in a picker without loading it.
  input: string;
  model: string | null;
  status: 'completed' | 'failed';
  latencyMs: number | null;
  usage: AgentRunResult['usage'];
}

// One JSON file per run, mirroring SuiteStore: a single run is a few KB, and a
// file keeps it readable and diffable without the app. Suites persist
// themselves through their own store, so only runs driven from the single-run
// surface land here — otherwise every suite run would be written twice.
@Injectable()
export class RunStore {
  private readonly logger = new Logger(RunStore.name);
  private readonly dir: string;

  constructor(config: ConfigService) {
    this.dir = config.getOrThrow<string>('EVAL_RUNS_DIR');
    mkdirSync(this.dir, { recursive: true });
  }

  // Written beside the target and renamed, so a reader never sees half a file.
  // Persisting must never fail the request that produced it: the answer is
  // already correct and already on its way to the caller.
  save(run: StoredRun): void {
    const path = this.path(run.id);
    if (!path) return;

    try {
      const temporary = `${path}.tmp`;
      writeFileSync(temporary, JSON.stringify(run));
      renameSync(temporary, path);
    } catch (error) {
      this.logger.error(`could not record run ${run.id}: ${String(error)}`);
    }
  }

  load(id: string): StoredRun | null {
    const path = this.path(id);
    if (!path) return null;

    try {
      return JSON.parse(readFileSync(path, 'utf8')) as StoredRun;
    } catch {
      return null;
    }
  }

  list(): StoredRunIndexEntry[] {
    let names: string[];

    try {
      names = readdirSync(this.dir);
    } catch (error) {
      this.logger.error(`could not read ${this.dir}: ${String(error)}`);
      return [];
    }

    return names
      .filter((name) => name.startsWith(PREFIX) && name.endsWith('.json'))
      .flatMap((name) => {
        const run = this.load(name.slice(PREFIX.length, -'.json'.length));
        return run ? [toIndexEntry(run)] : [];
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  // The id reaches here from a URL. Nest's ParseUUIDPipe rejects anything else
  // on the way in; this keeps the guarantee local to the code that builds a
  // path out of it.
  private path(id: string): string | null {
    if (!UUID.test(id)) {
      this.logger.warn(`refused a run id that is not a uuid: ${id}`);
      return null;
    }

    return join(this.dir, `${PREFIX}${id}.json`);
  }
}

export function toIndexEntry(run: StoredRun): StoredRunIndexEntry {
  const { input } = run.request;

  return {
    id: run.id,
    createdAt: run.createdAt,
    input:
      input.length > INPUT_PREVIEW_CHARS
        ? `${input.slice(0, INPUT_PREVIEW_CHARS)}…`
        : input,
    // The resolved model where there is one, the requested model otherwise: a
    // failed run may not have got as far as resolving a default.
    model: run.result?.model ?? run.request.model ?? null,
    status: run.result ? 'completed' : 'failed',
    latencyMs: run.result?.latencyMs ?? null,
    usage: run.result?.usage ?? null,
  };
}

export function toStoredRequest(dto: RunAgentDto): StoredRunRequest {
  return {
    input: dto.input,
    ...(dto.model ? { model: dto.model } : {}),
    ...(dto.tools ? { tools: dto.tools } : {}),
    ...(dto.skills ? { skills: dto.skills } : {}),
    ...(dto.memories ? { memories: dto.memories } : {}),
  };
}
