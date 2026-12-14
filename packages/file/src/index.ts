import { Command, Option } from '@commander-js/extra-typings';
import { Container } from 'inversify';
import { SYMBOLS } from '@playwright-orchestrator/core';
import { CreateArgs } from './create-args.js';
import { FileReportReader } from './file-report-reader.js';
import { FileShardHandler } from './file-shard-handler.js';
import { FileInitializer } from './file-initializer.js';
import { FileTestRunStore } from './file-test-run-store.js';
import { FileStore } from './file-store.js';
import { FILE_CONFIG, FILE_STORE } from './symbols.js';

export function register(container: Container, options: CreateArgs): void {
    container.bind(FILE_CONFIG).toConstantValue(options);
    container.bind(FILE_STORE).to(FileStore).inSingletonScope();
    container.bind(SYMBOLS.ReportReader).to(FileReportReader).inSingletonScope();
    container.bind(SYMBOLS.ShardHandler).to(FileShardHandler).inSingletonScope();
    container.bind(SYMBOLS.Initializer).to(FileInitializer).inSingletonScope();
    container.bind(SYMBOLS.TestRunStore).to(FileTestRunStore).inSingletonScope();
}

export function createOptions(command: Command) {
    command.addOption(
        new Option('--directory <string>', 'Directory to store test run data').default('test-runs').env('DIRECTORY'),
    );
}

export const description = 'Local file storage adapter';
