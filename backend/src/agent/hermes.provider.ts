import { Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HermesRunsClient } from './hermes-runs.js';

export const HERMES_CLIENT = Symbol('HERMES_CLIENT');

export const hermesClientProvider: Provider = {
  provide: HERMES_CLIENT,
  inject: [ConfigService],
  useFactory: (config: ConfigService) =>
    new HermesRunsClient(
      config.getOrThrow<string>('HERMES_BASE_URL').replace(/\/+$/, ''),
      config.getOrThrow<string>('HERMES_API_SERVER_KEY'),
    ),
};
