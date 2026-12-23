/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import type { PartialMessage } from 'esbuild';
import { createRequire } from 'node:module';
import { MessageChannel } from 'node:worker_threads';
import { mergeCumulativeDurations } from '../../../utils/profiling';
import { WorkerPool } from '../../../utils/worker-pool';
import type { AngularHostOptions } from '../angular-host';
import {
  AngularCompilation,
  AngularCompilationResult,
  DiagnosticModes,
  EmitFileResult,
} from './angular-compilation';
import type { CompilerOptionOverrides } from './compiler-options';

/**
 * An Angular compilation which uses a Node.js Worker thread to load and execute
 * the TypeScript and Angular compilers. This allows for longer synchronous actions
 * such as semantic and template diagnostics to be calculated in parallel to the
 * other aspects of the application bundling process. The worker thread also has
 * a separate memory pool which significantly reduces the need for adjusting the
 * main Node.js CLI process memory settings with large application code sizes.
 */
export class ParallelCompilation extends AngularCompilation {
  readonly #worker: WorkerPool;

  constructor(private readonly jit: boolean) {
    super();

    // TODO: Convert to import.meta usage during ESM transition
    const localRequire = createRequire(__filename);

    this.#worker = new WorkerPool({
      maxThreads: 1,
      idleTimeout: Infinity,
      filename: localRequire.resolve('./parallel-worker'),
    });
  }

  override async initialize(
    tsconfig: string,
    hostOptions: AngularHostOptions,
    compilerOptionOverrides?: CompilerOptionOverrides,
    buildType: 'application' | 'library' = 'application',
  ): Promise<AngularCompilationResult> {
    const stylesheetChannel = new MessageChannel();
    // The request identifier is required because Angular can issue multiple concurrent requests
    stylesheetChannel.port1.on(
      'message',
      ({ requestId, data, containingFile, stylesheetFile, order, className }) => {
        hostOptions
          .transformStylesheet(data, containingFile, stylesheetFile, order, className)
          .then((value) => stylesheetChannel.port1.postMessage({ requestId, value }))
          .catch((error) => stylesheetChannel.port1.postMessage({ requestId, error }));
      },
    );

    try {
      // Execute the initialize function in the worker thread
      return await this.#worker.run(
        {
          fileReplacements: hostOptions.fileReplacements,
          tsconfig,
          jit: this.jit,
          compilerOptionOverrides,
          buildType,
          stylesheetPort: stylesheetChannel.port2,
        },
        {
          name: 'initialize',
          transferList: [stylesheetChannel.port2],
        },
      );
    } finally {
      stylesheetChannel.port1.close();
    }
  }

  override async diagnoseFiles(
    modes = DiagnosticModes.All,
  ): Promise<{ errors?: PartialMessage[]; warnings?: PartialMessage[] }> {
    const { timings, ...result } = await this.#worker.run(modes, { name: 'diagnose' });
    if (timings) {
      mergeCumulativeDurations(timings);
    }

    return result;
  }

  override emitAffectedFiles(): Promise<Iterable<EmitFileResult>> {
    return this.#worker.run(undefined, { name: 'emit' });
  }

  override update(files: Set<string>): Promise<void> {
    return this.#worker.run(files, { name: 'update' });
  }

  override close() {
    return this.#worker.destroy();
  }
}
