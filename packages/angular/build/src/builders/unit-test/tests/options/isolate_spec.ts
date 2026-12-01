/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import { execute } from '../../index';
import {
  BASE_OPTIONS,
  describeBuilder,
  UNIT_TEST_BUILDER_INFO,
  setupApplicationTarget,
  expectLog,
} from '../setup';

describeBuilder(execute, UNIT_TEST_BUILDER_INFO, (harness) => {
  describe('Option: "isolate"', () => {
    beforeEach(async () => {
      setupApplicationTarget(harness);
    });

    it('should fail when isolate is true and runner is karma', async () => {
      harness.useTarget('test', {
        ...BASE_OPTIONS,
        runner: 'karma' as any,
        isolate: true,
      });

      const { result, logs } = await harness.executeOnce();
      expect(result?.success).toBeFalse();
      expectLog(logs, /The "isolate" option is only available for the "vitest" runner/);
    });

    it('should run tests successfully when isolate is true and runner is vitest', async () => {
      harness.useTarget('test', {
        ...BASE_OPTIONS,
        runner: 'vitest' as any,
        isolate: true,
      });

      const { result } = await harness.executeOnce();
      expect(result?.success).toBeTrue();
    });

    it('should run tests successfully when isolate is false and runner is vitest', async () => {
      harness.useTarget('test', {
        ...BASE_OPTIONS,
        runner: 'vitest' as any,
        isolate: false,
      });

      const { result } = await harness.executeOnce();
      expect(result?.success).toBeTrue();
    });

    it('should override isolate from the Vitest config file when set to false', async () => {
      harness.writeFile(
        'vitest-base.config.mts',
        `
          import { defineConfig } from 'vitest/config';

          export default defineConfig({
            test: {
              fileParallelism: false,
              isolate: true,
              setupFiles: ['./src/setup.ts'],
            },
          });
        `,
      );

      harness.writeFile(
        'src/setup.ts',
        `
          const global = globalThis as typeof globalThis & { setupCount?: number };
          global.setupCount = (global.setupCount ?? 0) + 1;
        `,
      );

      harness.writeFile(
        'src/app/first.spec.ts',
        `
          it('runs first', () => {
            expect(true).toBe(true);
          });
        `,
      );

      harness.writeFile(
        'src/app/second.spec.ts',
        `
          it('shares the test environment with the first spec file', () => {
            const global = globalThis as typeof globalThis & { setupCount?: number };
            expect(global.setupCount).toBeGreaterThan(1);
          });
        `,
      );

      harness.useTarget('test', {
        ...BASE_OPTIONS,
        runner: 'vitest' as any,
        runnerConfig: true,
        isolate: false,
      });

      const { result } = await harness.executeOnce();
      expect(result?.success).toBeTrue();
    });

    it('should preserve JIT NgModule scopes across spec files when isolate is false', async () => {
      setupApplicationTarget(harness, { aot: false });

      harness.writeFile(
        'vitest-base.config.mts',
        `
          import { defineConfig } from 'vitest/config';
          import { BaseSequencer, type TestSpecification } from 'vitest/node';

          class FileNameSequencer extends BaseSequencer {
            override async sort(files: TestSpecification[]) {
              return [...files].sort((a, b) => a.moduleId.localeCompare(b.moduleId));
            }
          }

          export default defineConfig({
            test: {
              fileParallelism: false,
              sequence: { sequencer: FileNameSequencer },
            },
          });
        `,
      );

      harness.writeFile(
        'src/app/legacy.ts',
        `
          import { CommonModule } from '@angular/common';
          import { Component, Injectable, NgModule, input } from '@angular/core';

          @Component({
            selector: 'app-legacy-list',
            standalone: false,
            template: '<ul><li *ngFor="let item of items" class="item">{{ item }}</li></ul>',
          })
          export class LegacyListComponent {
            items = ['a', 'b'];
          }

          @NgModule({
            imports: [CommonModule],
            declarations: [LegacyListComponent],
            exports: [LegacyListComponent],
          })
          export class LegacyModule {}

          @Component({
            selector: 'app-panel',
            imports: [LegacyModule],
            template: '<app-legacy-list />',
          })
          export class PanelComponent {
            label = input('');
          }

          @Injectable({ providedIn: 'root' })
          export class PanelRegistryService {
            isPanel(instance: unknown) {
              return instance instanceof PanelComponent;
            }
          }
        `,
      );

      harness.writeFile(
        'src/app/1-unrelated.spec.ts',
        `
          import { Injectable } from '@angular/core';
          import { TestBed } from '@angular/core/testing';

          @Injectable({ providedIn: 'root' })
          class UnrelatedService {
            value = 42;
          }

          describe('UnrelatedService', () => {
            it('is injectable', () => {
              expect(TestBed.inject(UnrelatedService).value).toBe(42);
            });
          });
        `,
      );

      harness.writeFile(
        'src/app/2-registry.spec.ts',
        `
          import { TestBed } from '@angular/core/testing';
          import { PanelRegistryService } from './legacy';

          describe('PanelRegistryService', () => {
            it('recognises non-panels', () => {
              expect(TestBed.inject(PanelRegistryService).isPanel({})).toBe(false);
            });
          });
        `,
      );

      harness.writeFile(
        'src/app/3-panel.spec.ts',
        `
          import { TestBed } from '@angular/core/testing';
          import { PanelComponent } from './legacy';

          describe('PanelComponent', () => {
            it('renders items using NgModule scope', () => {
              const fixture = TestBed.createComponent(PanelComponent);
              fixture.detectChanges();
              expect(fixture.nativeElement.querySelectorAll('.item').length).toBe(2);
            });
          });
        `,
      );

      harness.useTarget('test', {
        ...BASE_OPTIONS,
        runner: 'vitest' as any,
        runnerConfig: true,
        isolate: false,
        include: [
          'src/app/1-unrelated.spec.ts',
          'src/app/2-registry.spec.ts',
          'src/app/3-panel.spec.ts',
        ],
      });

      const { result } = await harness.executeOnce();
      expect(result?.success).toBeTrue();
    });
  });
});
