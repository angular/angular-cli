/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import { SchematicTestRunner, UnitTestTree } from '@angular-devkit/schematics/testing';
import { parse as parseJson } from 'jsonc-parser';
import { Schema as ApplicationOptions } from '../application/schema';
import { Builders } from '../utility/workspace-models';
import { Schema as WorkspaceOptions } from '../workspace/schema';
import { Schema as WebWorkerOptions } from './schema';

describe('Web Worker Schematic', () => {
  const schematicRunner = new SchematicTestRunner(
    '@schematics/angular',
    require.resolve('../collection.json'),
  );
  const defaultOptions: WebWorkerOptions = {
    project: 'bar',
    name: 'app',
    snippet: true,
  };

  let appTree: UnitTestTree;

  const workspaceOptions: WorkspaceOptions = {
    name: 'workspace',
    newProjectRoot: 'projects',
    version: '8.0.0',
  };

  const appOptions: ApplicationOptions = {
    name: 'bar',
    inlineStyle: false,
    inlineTemplate: false,
    routing: true,
    skipTests: false,
    skipPackageJson: false,
  };

  beforeEach(async () => {
    appTree = await schematicRunner.runSchematic('workspace', workspaceOptions);
    appTree = await schematicRunner.runSchematic('application', appOptions, appTree);
  });

  it('should put the worker file in the project root', async () => {
    const tree = await schematicRunner.runSchematic('web-worker', defaultOptions, appTree);
    const path = '/projects/bar/src/app/app.worker.ts';
    expect(tree.exists(path)).toEqual(true);
  });

  it('should put the tsconfig.worker.json file in the project root', async () => {
    const tree = await schematicRunner.runSchematic('web-worker', defaultOptions, appTree);
    const path = '/projects/bar/tsconfig.worker.json';
    expect(tree.exists(path)).toEqual(true);

    const { compilerOptions } = parseJson(tree.readContent(path).toString());
    expect(compilerOptions.outDir).toBe('../../out-tsc/worker');
  });

  it('should add the webWorkerTsConfig option to workspace', async () => {
    const tree = await schematicRunner.runSchematic('web-worker', defaultOptions, appTree);
    const { projects } = JSON.parse(tree.readContent('/angular.json'));
    expect(projects.bar.architect.build.options.webWorkerTsConfig).toBe(
      'projects/bar/tsconfig.worker.json',
    );
  });

  it('should not add the webWorkerTsConfig option to a unit-test builder test target', async () => {
    const tree = await schematicRunner.runSchematic('web-worker', defaultOptions, appTree);
    const { projects } = JSON.parse(tree.readContent('/angular.json'));
    expect(projects.bar.architect.test.builder).toBe(Builders.BuildUnitTest);
    expect(projects.bar.architect.test.options?.webWorkerTsConfig).toBeUndefined();
  });

  it('should add the webWorkerTsConfig option to a karma builder test target', async () => {
    const config = JSON.parse(appTree.readContent('/angular.json'));
    config.projects.bar.architect.test = { builder: Builders.BuildKarma, options: {} };
    appTree.overwrite('/angular.json', JSON.stringify(config, undefined, 2));

    const tree = await schematicRunner.runSchematic('web-worker', defaultOptions, appTree);
    const { projects } = JSON.parse(tree.readContent('/angular.json'));
    expect(projects.bar.architect.test.options.webWorkerTsConfig).toBe(
      'projects/bar/tsconfig.worker.json',
    );
  });

  it('should add snippet to sibling file', async () => {
    const tree = await schematicRunner.runSchematic('web-worker', defaultOptions, appTree);
    const appComponent = tree.readContent('/projects/bar/src/app/app.ts');
    expect(appComponent).toContain(`new Worker(new URL('./${defaultOptions.name}.worker`);
    expect(appComponent).toContain('console.log(`page got message: ${data}`)');
  });

  it('should add snippet to the component file and not a server configuration file', async () => {
    appTree.create('/projects/bar/src/app/app.config.server.ts', 'export const config = {};\n');
    const tree = await schematicRunner.runSchematic('web-worker', defaultOptions, appTree);

    const appComponent = tree.readContent('/projects/bar/src/app/app.ts');
    expect(appComponent).toContain(`new Worker(new URL('./${defaultOptions.name}.worker`);

    const serverConfig = tree.readContent('/projects/bar/src/app/app.config.server.ts');
    expect(serverConfig).not.toContain('new Worker');
  });

  it(`should add snippet to a sibling file whose name ends with 'server'`, async () => {
    appTree.create('/projects/bar/src/app/observer.ts', 'export class Observer {}\n');
    const options = { ...defaultOptions, name: 'observer' };
    const tree = await schematicRunner.runSchematic('web-worker', options, appTree);

    const content = tree.readContent('/projects/bar/src/app/observer.ts');
    expect(content).toContain(`new Worker(new URL('./observer.worker`);
  });

  it('should not add snippet to a file whose name only starts with the worker name', async () => {
    appTree.create('/projects/bar/src/app/app-header.ts', 'export class AppHeader {}\n');
    const tree = await schematicRunner.runSchematic('web-worker', defaultOptions, appTree);

    expect(tree.readContent('/projects/bar/src/app/app-header.ts')).not.toContain('new Worker');
    expect(tree.readContent('/projects/bar/src/app/app.ts')).toContain(
      `new Worker(new URL('./${defaultOptions.name}.worker`,
    );
  });

  it('should add snippet to a dasherized sibling file when the name is in camel case', async () => {
    appTree.create('/projects/bar/src/app/data-processor.ts', 'export class DataProcessor {}\n');
    const options = { ...defaultOptions, name: 'dataProcessor' };
    const tree = await schematicRunner.runSchematic('web-worker', options, appTree);

    expect(tree.exists('/projects/bar/src/app/data-processor.worker.ts')).toBeTrue();
    expect(tree.readContent('/projects/bar/src/app/data-processor.ts')).toContain(
      `new Worker(new URL('./data-processor.worker`,
    );
  });

  it('should reference the generated worker file when the sibling file is in camel case', async () => {
    appTree.create('/projects/bar/src/app/dataProcessor.ts', 'export class DataProcessor {}\n');
    const options = { ...defaultOptions, name: 'dataProcessor' };
    const tree = await schematicRunner.runSchematic('web-worker', options, appTree);

    expect(tree.exists('/projects/bar/src/app/data-processor.worker.ts')).toBeTrue();
    expect(tree.readContent('/projects/bar/src/app/dataProcessor.ts')).toContain(
      `new Worker(new URL('./data-processor.worker`,
    );
  });

  it('should not add snippet to a declaration file', async () => {
    appTree.create('/projects/bar/src/app/app.d.ts', 'declare const foo: string;\n');
    const tree = await schematicRunner.runSchematic('web-worker', defaultOptions, appTree);

    expect(tree.readContent('/projects/bar/src/app/app.d.ts')).not.toContain('new Worker');
    expect(tree.readContent('/projects/bar/src/app/app.ts')).toContain(
      `new Worker(new URL('./${defaultOptions.name}.worker`,
    );
  });

  it(`should add 'tsconfig.worker.json' outside of 'src' directory in root app`, async () => {
    const rootAppOptions = { ...appOptions, projectRoot: '', name: 'foo' };
    const workerOptions = { ...defaultOptions, project: 'foo' };

    appTree = await schematicRunner.runSchematic('application', rootAppOptions, appTree);
    const tree = await schematicRunner.runSchematic('web-worker', workerOptions, appTree);
    const path = '/tsconfig.worker.json';
    expect(tree.exists(path)).toEqual(true);

    const { compilerOptions } = parseJson(tree.readContent(path).toString());
    expect(compilerOptions.outDir).toBe('./out-tsc/worker');
  });

  it(`should keep the existing 'tsconfig.worker.json' when adding another worker`, async () => {
    let tree = await schematicRunner.runSchematic('web-worker', defaultOptions, appTree);
    // The file no longer matches the template once it was customized or formatted by the CLI.
    const path = '/projects/bar/tsconfig.worker.json';
    const customized = `{ "compilerOptions": { "lib": ["es2022", "webworker"] } }\n`;
    tree.overwrite(path, customized);

    tree = await schematicRunner.runSchematic(
      'web-worker',
      { ...defaultOptions, name: 'other' },
      tree,
    );

    expect(tree.exists('/projects/bar/src/app/other.worker.ts')).toBeTrue();
    expect(tree.readContent(path)).toBe(customized);
  });
});
