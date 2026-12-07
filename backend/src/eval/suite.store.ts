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
import { Suite, SuiteIndexEntry, toIndexEntry } from './suite.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PREFIX = 'suite-';

// One JSON file per suite, holding every run in full. A suite is ~100 runs of
// a few KB: a database would buy nothing here, and a file keeps a finished
// suite readable and diffable without the app.
@Injectable()
export class SuiteStore {
  private readonly logger = new Logger(SuiteStore.name);
  private readonly dir: string;

  constructor(config: ConfigService) {
    this.dir = config.getOrThrow<string>('EVAL_SUITES_DIR');
    mkdirSync(this.dir, { recursive: true });
  }

  // Called after every run, so a crashed or abandoned suite keeps what it has.
  // Written beside the target and renamed, so a reader never sees half a file.
  save(suite: Suite): void {
    const path = this.path(suite.id);
    if (!path) return;

    const temporary = `${path}.tmp`;
    writeFileSync(temporary, JSON.stringify(suite));
    renameSync(temporary, path);
  }

  load(id: string): Suite | null {
    const path = this.path(id);
    if (!path) return null;

    try {
      return JSON.parse(readFileSync(path, 'utf8')) as Suite;
    } catch {
      return null;
    }
  }

  list(): SuiteIndexEntry[] {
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
        const suite = this.load(name.slice(PREFIX.length, -'.json'.length));
        return suite ? [toIndexEntry(suite)] : [];
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  // The id reaches here from a URL. Nest's ParseUUIDPipe rejects anything else
  // on the way in; this keeps the guarantee local to the code that builds a
  // path out of it.
  private path(id: string): string | null {
    if (!UUID.test(id)) {
      this.logger.warn(`refused a suite id that is not a uuid: ${id}`);
      return null;
    }

    return join(this.dir, `${PREFIX}${id}.json`);
  }
}
