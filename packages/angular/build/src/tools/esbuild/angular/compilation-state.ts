/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import type { CompilerOptions } from '@angular/compiler-cli';
import type { AngularCompilation, FileTransformResult } from '../../angular/compilation';
import { FileReferenceTracker } from './file-reference-tracker';
import { OnDemandTransformState } from './on-demand-transform-state';

export abstract class AngularCompilationContext {
  abstract readonly compilation?: AngularCompilation;
  abstract readonly hasTransformFile: boolean;
  abstract readonly referencedFileTracker: FileReferenceTracker;
  abstract readonly onDemandState: OnDemandTransformState;
  abstract isPrimary(): this is PrimaryCompilationContext;
  abstract readonly waitUntilReady: Promise<boolean>;

  /** Resolves once the primary build has loaded all files and collected its on-demand results. */
  abstract readonly waitUntilLoaded: Promise<void>;
  abstract getCompilerOptions(): Promise<CompilerOptions>;
  abstract transformFile(filename: string, content: string): Promise<FileTransformResult | null>;
  abstract getReferencedFiles(): string[];

  /** Registers a bundle as a user of the compilation. */
  abstract retain(consumer?: AngularCompilationContext): void;

  /** Unregisters a bundle and disposes the compilation once it is no longer needed. */
  abstract release(consumer?: AngularCompilationContext): Promise<void>;
  abstract dispose(): Promise<void>;

  createSecondaryContext(): AngularCompilationContext {
    return new SecondaryCompilationContext(this);
  }
}

export class PrimaryCompilationContext extends AngularCompilationContext {
  readonly #compilation: AngularCompilation;
  readonly referencedFileTracker = new FileReferenceTracker();
  readonly onDemandState = new OnDemandTransformState();
  readonly #consumers = new Set<AngularCompilationContext>();
  #primaryReleased = false;
  #lastReferencedFiles: readonly string[] = [];
  #pendingLoad = true;
  #resolveLoaded: (() => void) | undefined;
  #loadedPromise: Promise<void> | undefined;
  #pendingCompilation = true;
  #resolveCompilationReady: ((value: boolean) => void) | undefined;
  #compilationReadyPromise: Promise<boolean> | undefined;
  #hasErrors = true;

  #compilerOptions: CompilerOptions | undefined;
  #resolveCompilerOptions: ((options: CompilerOptions) => void) | undefined;
  #compilerOptionsPromise: Promise<CompilerOptions> | undefined;

  constructor(compilation: AngularCompilation) {
    super();
    this.#compilation = compilation;
  }

  override isPrimary(): this is PrimaryCompilationContext {
    return true;
  }

  override get compilation(): AngularCompilation {
    return this.#compilation;
  }

  override get hasTransformFile(): boolean {
    return typeof this.#compilation.transformFile === 'function';
  }

  override transformFile(filename: string, content: string): Promise<FileTransformResult | null> {
    if (!this.#compilation.transformFile) {
      return Promise.resolve(null);
    }

    return this.#compilation.transformFile(filename, content);
  }

  setReferencedFiles(files: readonly string[]): void {
    this.#lastReferencedFiles = files;
  }

  override getReferencedFiles(): string[] {
    return [...this.#lastReferencedFiles, ...this.referencedFileTracker.referencedFiles];
  }

  override get waitUntilLoaded(): Promise<void> {
    if (!this.#pendingLoad) {
      return Promise.resolve();
    }

    this.#loadedPromise ??= new Promise((resolve) => {
      this.#resolveLoaded = resolve;
    });

    return this.#loadedPromise;
  }

  markAsLoaded(): void {
    this.#pendingLoad = false;
    this.#resolveLoaded?.();
    this.#resolveLoaded = undefined;
    this.#loadedPromise = undefined;
  }

  override get waitUntilReady(): Promise<boolean> {
    if (!this.#pendingCompilation) {
      return Promise.resolve(this.#hasErrors);
    }

    this.#compilationReadyPromise ??= new Promise((resolve) => {
      this.#resolveCompilationReady = resolve;
    });

    return this.#compilationReadyPromise;
  }

  override getCompilerOptions(): Promise<CompilerOptions> {
    if (this.#compilerOptions) {
      return Promise.resolve(this.#compilerOptions);
    }

    if (!this.#pendingCompilation) {
      return Promise.resolve({});
    }

    this.#compilerOptionsPromise ??= new Promise((resolve) => {
      this.#resolveCompilerOptions = resolve;
    });

    return this.#compilerOptionsPromise;
  }

  setCompilerOptions(options: CompilerOptions): void {
    this.#compilerOptions = options;
    this.#resolveCompilerOptions?.(options);
    this.#resolveCompilerOptions = undefined;
    this.#compilerOptionsPromise = undefined;
  }

  markAsReady(hasErrors: boolean): void {
    this.#hasErrors = hasErrors;
    this.#resolveCompilationReady?.(hasErrors);
    this.#resolveCompilationReady = undefined;
    this.#compilationReadyPromise = undefined;
    this.#pendingCompilation = false;

    if (this.#resolveCompilerOptions) {
      this.#resolveCompilerOptions(this.#compilerOptions ?? {});
      this.#resolveCompilerOptions = undefined;
      this.#compilerOptionsPromise = undefined;
    }
  }

  markAsInProgress(): void {
    this.#pendingCompilation = true;
    this.#pendingLoad = true;
    this.#compilerOptions = undefined;
  }

  override retain(consumer: AngularCompilationContext = this): void {
    this.#consumers.add(consumer);
  }

  override release(consumer: AngularCompilationContext = this): Promise<void> {
    this.#consumers.delete(consumer);
    this.#primaryReleased ||= consumer === this;

    // On-demand transforms need the compilation until every bundle has finished loading files.
    // Otherwise, all output was emitted at the start of the primary build.
    if (!this.#primaryReleased || (this.hasTransformFile && this.#consumers.size > 0)) {
      return Promise.resolve();
    }

    return this.dispose();
  }

  #disposal: Promise<void> | undefined;

  override dispose(): Promise<void> {
    // Reuse any in progress disposal to ensure all callers can await completion
    return (this.#disposal ??= this.#close());
  }

  async #close(): Promise<void> {
    this.markAsReady(true);
    this.markAsLoaded();
    try {
      await this.#compilation.close?.();
    } catch {
      // Suppress closure errors to avoid unhandled rejections during teardown.
    }
  }
}

export class SecondaryCompilationContext extends AngularCompilationContext {
  readonly #fallbackReferencedFileTracker = new FileReferenceTracker();
  readonly #fallbackOnDemandState = new OnDemandTransformState();

  constructor(private readonly primaryContext?: AngularCompilationContext) {
    super();
  }

  override isPrimary(): this is PrimaryCompilationContext {
    return false;
  }

  override get compilation(): undefined {
    return undefined;
  }

  override get hasTransformFile(): boolean {
    return this.primaryContext?.hasTransformFile ?? false;
  }

  override get referencedFileTracker(): FileReferenceTracker {
    return this.primaryContext?.referencedFileTracker ?? this.#fallbackReferencedFileTracker;
  }

  override get onDemandState(): OnDemandTransformState {
    return this.primaryContext?.onDemandState ?? this.#fallbackOnDemandState;
  }

  override transformFile(filename: string, content: string): Promise<FileTransformResult | null> {
    return this.primaryContext?.transformFile(filename, content) ?? Promise.resolve(null);
  }

  override getReferencedFiles(): string[] {
    return (
      this.primaryContext?.getReferencedFiles() ?? [
        ...this.#fallbackReferencedFileTracker.referencedFiles,
      ]
    );
  }

  override get waitUntilLoaded(): Promise<void> {
    return this.primaryContext?.waitUntilLoaded ?? Promise.resolve();
  }

  override retain(consumer: AngularCompilationContext = this): void {
    this.primaryContext?.retain(consumer);
  }

  override release(consumer: AngularCompilationContext = this): Promise<void> {
    return this.primaryContext?.release(consumer) ?? Promise.resolve();
  }

  override get waitUntilReady(): Promise<boolean> {
    return this.primaryContext?.waitUntilReady ?? Promise.resolve(false);
  }

  override getCompilerOptions(): Promise<CompilerOptions> {
    return this.primaryContext?.getCompilerOptions() ?? Promise.resolve({});
  }

  override async dispose(): Promise<void> {
    // No-op for secondary context to avoid disposing the primary compilation worker
  }
}
