/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {
  parseBunDependencies,
  parseBunError,
  parseNpmBeforeDate,
  parseNpmLikeDependencies,
  parseNpmLikeError,
  parseNpmLikeManifest,
  parseNpmLikeMetadata,
  parseNpmReleaseAge,
  parsePnpmReleaseAge,
  parsePnpmReleaseAgeExclude,
  parseYarnClassicDependencies,
  parseYarnClassicError,
  parseYarnClassicManifest,
  parseYarnModernDependencies,
  parseYarnModernError,
  parseYarnModernManifest,
  parseYarnReleaseAge,
} from './parsers';

describe('parsers', () => {
  describe('parseNpmLikeDependencies', () => {
    it('should parse simple dependencies', () => {
      const stdout = JSON.stringify({
        dependencies: {
          rxjs: {
            version: '7.8.2',
          },
        },
      });
      const deps = parseNpmLikeDependencies(stdout);
      expect(deps.size).toBe(1);
      expect(deps.get('rxjs')).toEqual({ name: 'rxjs', version: '7.8.2', path: undefined });
    });

    it('should parse dependencies from current subproject and hoisted root', () => {
      const stdout = JSON.stringify({
        version: '1.0.0',
        name: 'monorepo-root',
        dependencies: {
          app: {
            version: '1.0.0',
            resolved: 'file:../packages/app',
            dependencies: {
              rxjs: {
                version: '7.8.1',
              },
            },
          },
          typescript: {
            version: '5.9.3',
          },
        },
      });

      const deps = parseNpmLikeDependencies(stdout, undefined, { workspacePackageName: 'app' });
      expect(deps.size).toBe(2);
      expect(deps.get('rxjs')).toEqual({ name: 'rxjs', version: '7.8.1', path: undefined });
      expect(deps.get('typescript')).toEqual({
        name: 'typescript',
        version: '5.9.3',
        path: undefined,
      });
    });

    it('should parse dependencies from array when workspacePackageName matches a project', () => {
      const stdout = JSON.stringify([
        {
          name: 'monorepo-root',
          version: '1.0.0',
          path: '/workspace',
          dependencies: {
            typescript: {
              version: '5.9.3',
            },
          },
        },
        {
          name: 'app',
          version: '1.0.0',
          path: '/workspace/apps/test-app',
          dependencies: {
            rxjs: {
              version: '7.8.2',
            },
          },
        },
      ]);

      const deps = parseNpmLikeDependencies(stdout, undefined, { workspacePackageName: 'app' });
      expect(deps.size).toBe(2);
      expect(deps.get('rxjs')).toEqual({ name: 'rxjs', version: '7.8.2', path: undefined });
      expect(deps.get('typescript')).toEqual({
        name: 'typescript',
        version: '5.9.3',
        path: undefined,
      });
    });

    it('should parse dependencies from array when workspacePackageName matches the root project', () => {
      const stdout = JSON.stringify([
        {
          name: 'monorepo-root',
          version: '1.0.0',
          path: '/workspace',
          dependencies: {
            typescript: {
              version: '5.9.3',
            },
          },
        },
        {
          name: 'other-app',
          version: '1.0.0',
          path: '/workspace/apps/other-app',
          dependencies: {
            rxjs: {
              version: '7.8.2',
            },
          },
        },
      ]);

      const deps = parseNpmLikeDependencies(stdout, undefined, {
        workspacePackageName: 'monorepo-root',
      });
      expect(deps.size).toBe(1);
      expect(deps.get('typescript')).toEqual({
        name: 'typescript',
        version: '5.9.3',
        path: undefined,
      });
    });

    it('should parse nested dependencies and supplement with hoisted root dependencies in npm workspaces', () => {
      const stdout = JSON.stringify({
        name: 'monorepo-root',
        version: '1.0.0',
        dependencies: {
          app: {
            version: '1.0.0',
            resolved: 'file:apps/test-app',
            dependencies: {
              rxjs: {
                version: '7.8.2',
              },
            },
          },
          typescript: {
            version: '5.9.3',
          },
        },
      });

      const deps = parseNpmLikeDependencies(stdout, undefined, {
        workspacePackageName: 'app',
      });
      expect(deps.size).toBe(2);
      expect(deps.get('rxjs')).toEqual({ name: 'rxjs', version: '7.8.2', path: undefined });
      expect(deps.get('typescript')).toEqual({
        name: 'typescript',
        version: '5.9.3',
        path: undefined,
      });
    });

    it('should return empty map and not throw on empty array or non-object json', () => {
      expect(parseNpmLikeDependencies('[]').size).toBe(0);
      expect(parseNpmLikeDependencies('null').size).toBe(0);
      expect(parseNpmLikeDependencies('"not-an-object"').size).toBe(0);
    });
  });

  describe('parseNpmLikeError', () => {
    it('should parse a structured JSON error from modern yarn', () => {
      const stdout = JSON.stringify({
        code: 'ERR_PNPM_NO_SUCH_PACKAGE',
        summary: 'No such package.',
        detail: 'Package not found.',
      });
      const error = parseNpmLikeError(stdout);
      expect(error).toEqual({
        code: 'ERR_PNPM_NO_SUCH_PACKAGE',
        summary: 'No such package.',
        detail: 'Package not found.',
      });
    });

    it('should parse a plain text error from npm', () => {
      const stdout =
        'npm error code E404\nnpm error 404 Not Found - GET https://registry.example.com/non-existent-package';
      const error = parseNpmLikeError(stdout);
      expect(error).toEqual({
        code: 'E404',
        summary: '404 Not Found - GET https://registry.example.com/non-existent-package',
      });
    });

    it('should parse a plain text error from npm with ERR!', () => {
      const stderr =
        'npm ERR! code E404\nnpm ERR! 404 Not Found - GET https://registry.example.com/non-existent-package';
      const error = parseNpmLikeError(stderr);
      expect(error).toEqual({
        code: 'E404',
        summary: '404 Not Found - GET https://registry.example.com/non-existent-package',
      });
    });

    it('should parse a structured JSON error with a message property', () => {
      const stderr = JSON.stringify({
        code: 'EUNSUPPORTEDPROTOCOL',
        message: 'Unsupported protocol.',
        detail: 'The protocol "invalid:" is not supported.',
      });
      const error = parseNpmLikeError(stderr);
      expect(error).toEqual({
        code: 'EUNSUPPORTEDPROTOCOL',
        summary: 'Unsupported protocol.',
        detail: 'The protocol "invalid:" is not supported.',
      });
    });

    it('should return null for empty stdout', () => {
      const error = parseNpmLikeError('');
      expect(error).toBeNull();
    });

    it('should return null for unparsable stdout', () => {
      const error = parseNpmLikeError('An unexpected error occurred.');
      expect(error).toBeNull();
    });

    it('should parse a structured JSON error wrapped in an error property (npm 12+ format)', () => {
      const stdout = JSON.stringify({
        error: {
          code: 'E404',
          summary: 'Not Found',
          detail: 'Package not found.',
        },
      });
      const error = parseNpmLikeError(stdout);
      expect(error).toEqual({
        code: 'E404',
        summary: 'Not Found',
        detail: 'Package not found.',
      });
    });

    it('should parse a structured JSON error wrapped in an array', () => {
      const stdout = JSON.stringify([
        {
          code: 'E404',
          summary: 'Not Found',
          detail: 'Package not found.',
        },
      ]);
      const error = parseNpmLikeError(stdout);
      expect(error).toEqual({
        code: 'E404',
        summary: 'Not Found',
        detail: 'Package not found.',
      });
    });

    it('should parse a structured JSON error wrapped in both an array and an error property', () => {
      const stdout = JSON.stringify([
        {
          error: {
            code: 'E404',
            summary: 'Not Found',
            detail: 'Package not found.',
          },
        },
      ]);
      const error = parseNpmLikeError(stdout);
      expect(error).toEqual({
        code: 'E404',
        summary: 'Not Found',
        detail: 'Package not found.',
      });
    });
  });

  describe('parseNpmLikeManifest', () => {
    it('should parse a single manifest', () => {
      const stdout = JSON.stringify({ name: 'foo', version: '1.0.0' });
      expect(parseNpmLikeManifest(stdout)).toEqual({ name: 'foo', version: '1.0.0' });
    });

    it('should return the last manifest from an array', () => {
      const stdout = JSON.stringify([
        { name: 'foo', version: '1.0.0' },
        { name: 'foo', version: '1.1.0' },
      ]);
      expect(parseNpmLikeManifest(stdout)).toEqual({ name: 'foo', version: '1.1.0' });
    });

    it('should return the highest version manifest from an unsorted array', () => {
      const stdout = JSON.stringify([
        { name: 'foo', version: '1.1.0' },
        { name: 'foo', version: '1.0.0' },
      ]);
      expect(parseNpmLikeManifest(stdout)).toEqual({ name: 'foo', version: '1.1.0' });
    });

    it('should skip invalid manifests in an array', () => {
      const stdout = JSON.stringify([
        { name: 'foo', version: '1.0.0' },
        { name: 'foo' }, // Missing version
        { version: '1.2.0' }, // Missing name
        null,
        'invalid',
      ]);
      expect(parseNpmLikeManifest(stdout)).toEqual({ name: 'foo', version: '1.0.0' });
    });

    it('should return null if no valid manifests found in the array', () => {
      const stdout = JSON.stringify([{ name: 'foo' }, { version: '1.2.0' }]);
      expect(parseNpmLikeManifest(stdout)).toBeNull();
    });

    it('should return null for invalid single object', () => {
      const stdout = JSON.stringify({ name: 'foo' }); // Missing version
      expect(parseNpmLikeManifest(stdout)).toBeNull();
    });

    it('should skip manifests with invalid semver versions in an array', () => {
      const stdout = JSON.stringify([
        { name: 'foo', version: '1.0.0' },
        { name: 'foo', version: 'invalid-version' },
        { name: 'foo', version: '1.0' },
      ]);
      expect(parseNpmLikeManifest(stdout)).toEqual({ name: 'foo', version: '1.0.0' });
    });

    it('should return null for single object with invalid semver version', () => {
      const stdout = JSON.stringify({ name: 'foo', version: 'invalid-version' });
      expect(parseNpmLikeManifest(stdout)).toBeNull();
    });

    it('should return null for empty stdout', () => {
      expect(parseNpmLikeManifest('')).toBeNull();
    });
  });

  describe('parseNpmLikeMetadata', () => {
    it('should parse a single metadata object', () => {
      const stdout = JSON.stringify({
        name: 'foo',
        'dist-tags': { latest: '1.0.0' },
        versions: ['1.0.0'],
      });
      expect(parseNpmLikeMetadata(stdout)).toEqual({
        name: 'foo',
        'dist-tags': { latest: '1.0.0' },
        versions: ['1.0.0'],
      });
    });

    it('should parse metadata from an array (npm 12+ format)', () => {
      const stdout = JSON.stringify([
        {
          name: 'foo',
          'dist-tags': { latest: '1.0.0' },
          versions: ['1.0.0'],
        },
      ]);
      expect(parseNpmLikeMetadata(stdout)).toEqual({
        name: 'foo',
        'dist-tags': { latest: '1.0.0' },
        versions: ['1.0.0'],
      });
    });

    it('should return the first valid metadata from an array', () => {
      const stdout = JSON.stringify([
        { name: 'foo' }, // Invalid (missing versions and dist-tags)
        {
          name: 'foo',
          'dist-tags': { latest: '1.0.0' },
          versions: ['1.0.0'],
        },
      ]);
      expect(parseNpmLikeMetadata(stdout)).toEqual({
        name: 'foo',
        'dist-tags': { latest: '1.0.0' },
        versions: ['1.0.0'],
      });
    });

    it('should return null if no valid metadata is found in an array', () => {
      const stdout = JSON.stringify([{ name: 'foo' }, { versions: ['1.0.0'] }]);
      expect(parseNpmLikeMetadata(stdout)).toBeNull();
    });

    it('should return null for invalid single object', () => {
      const stdout = JSON.stringify({ name: 'foo' }); // Missing versions and dist-tags
      expect(parseNpmLikeMetadata(stdout)).toBeNull();
    });

    it('should return null for empty stdout', () => {
      expect(parseNpmLikeMetadata('')).toBeNull();
    });
  });

  describe('parseYarnClassicManifest', () => {
    it('should parse a valid manifest', () => {
      const stdout = JSON.stringify({
        type: 'inspect',
        data: { name: 'foo', version: '1.0.0' },
      });
      expect(parseYarnClassicManifest(stdout)).toEqual({ name: 'foo', version: '1.0.0' });
    });

    it('should return null for invalid manifest', () => {
      const stdout = JSON.stringify({
        type: 'inspect',
        data: { name: 'foo' },
      });
      expect(parseYarnClassicManifest(stdout)).toBeNull();
    });

    it('should return null if no inspect type found', () => {
      const stdout = JSON.stringify({
        type: 'other',
        data: { name: 'foo', version: '1.0.0' },
      });
      expect(parseYarnClassicManifest(stdout)).toBeNull();
    });
  });

  describe('parseYarnModernManifest', () => {
    const stdout = JSON.stringify({
      name: 'foo',
      version: '2.0.0',
      'dist-tags': { latest: '2.0.0', next: '2.1.0-next.0' },
    });

    it('should return manifest with dist-tags stripped when requested dist-tag matches', () => {
      expect(parseYarnModernManifest(stdout, undefined, { version: 'latest' })).toEqual({
        name: 'foo',
        version: '2.0.0',
      });
    });

    it('should return null when requested dist-tag does not exist', () => {
      expect(parseYarnModernManifest(stdout, undefined, { version: 'nonexistent-tag' })).toBeNull();
    });

    it('should return null when requested dist-tag matches an inherited Object.prototype key', () => {
      expect(parseYarnModernManifest(stdout, undefined, { version: 'toString' })).toBeNull();
      expect(parseYarnModernManifest(stdout, undefined, { version: 'constructor' })).toBeNull();
    });

    it('should return null when requested dist-tag resolves to a different version than the manifest', () => {
      expect(parseYarnModernManifest(stdout, undefined, { version: 'next' })).toBeNull();
    });

    it('should return null when a dist-tag is requested but dist-tags is missing or invalid', () => {
      const withoutDistTags = JSON.stringify({ name: 'foo', version: '2.0.0' });
      expect(parseYarnModernManifest(withoutDistTags, undefined, { version: 'latest' })).toBeNull();

      const arrayDistTags = JSON.stringify({ name: 'foo', version: '2.0.0', 'dist-tags': [] });
      expect(parseYarnModernManifest(arrayDistTags, undefined, { version: 'latest' })).toBeNull();
    });

    it('should skip dist-tag validation for SemVer versions and ranges and still strip dist-tags', () => {
      expect(parseYarnModernManifest(stdout, undefined, { version: '^2.0.0' })).toEqual({
        name: 'foo',
        version: '2.0.0',
      });
      expect(parseYarnModernManifest(stdout)).toEqual({ name: 'foo', version: '2.0.0' });
    });

    it('should return null for empty or invalid stdout', () => {
      expect(parseYarnModernManifest('')).toBeNull();
      expect(parseYarnModernManifest(JSON.stringify({ name: 'foo' }))).toBeNull();
    });
  });

  describe('parseYarnClassicError', () => {
    it('should parse a 404 from verbose logs', () => {
      const stdout =
        '{"type":"verbose","data":"Request "https://registry.example.com/non-existent-package" finished with status code 404."}';
      const error = parseYarnClassicError(stdout);
      expect(error).toEqual({
        code: 'E404',
        summary: 'Request failed with status code 404.',
      });
    });

    it('should parse a non-404 HTTP error from verbose logs', () => {
      const stdout =
        '{"type":"verbose","data":"Request "https://registry.example.com/private-package" finished with status code 401."}';
      const error = parseYarnClassicError(stdout);
      expect(error).toEqual({
        code: 'E401',
        summary: 'Request failed with status code 401.',
      });
    });

    it('should parse a generic JSON error when no HTTP status is found', () => {
      const stdout = '{"type":"error","data":"An unexpected error occurred."}';
      const error = parseYarnClassicError(stdout);
      expect(error).toEqual({
        code: 'UNKNOWN_ERROR',
        summary: 'An unexpected error occurred.',
      });
    });

    it('should return null for empty stdout', () => {
      const error = parseYarnClassicError('');
      expect(error).toBeNull();
    });

    it('should return null for unparsable stdout', () => {
      const error = parseYarnClassicError('A random error message.');
      expect(error).toBeNull();
    });
  });

  describe('parseYarnClassicDependencies', () => {
    it('should parse yarn classic list output', () => {
      const stdout = JSON.stringify({
        type: 'tree',
        data: {
          trees: [{ name: 'rxjs@7.8.2', children: [] }],
        },
      });

      const deps = parseYarnClassicDependencies(stdout);
      expect(deps.size).toBe(1);
      expect(deps.get('rxjs')).toEqual({ name: 'rxjs', version: '7.8.2' });
    });

    it('should handle scoped packages', () => {
      const stdout = JSON.stringify({
        type: 'tree',
        data: {
          trees: [{ name: '@angular/core@18.0.0', children: [] }],
        },
      });

      const deps = parseYarnClassicDependencies(stdout);
      expect(deps.size).toBe(1);
      expect(deps.get('@angular/core')).toEqual({ name: '@angular/core', version: '18.0.0' });
    });

    it('should return empty map for empty stdout', () => {
      expect(parseYarnClassicDependencies('').size).toBe(0);
    });
  });

  describe('parseBunDependencies', () => {
    it('should parse bun pm ls output', () => {
      const stdout = `
/tmp/angular-cli-e2e-PiL5n3/e2e-test/assets/19.0-project-1767113081927 node_modules (1084)
├── @angular-devkit/build-angular@20.3.13
├── @angular/cli@20.3.13
├── jasmine-core @5.6.0
├── rxjs @7.8.2
└── zone.js @0.15.1
`.trim();

      const deps = parseBunDependencies(stdout);
      expect(deps.size).toBe(5);
      expect(deps.get('@angular-devkit/build-angular')).toEqual({
        name: '@angular-devkit/build-angular',
        version: '20.3.13',
      });
      expect(deps.get('@angular/cli')).toEqual({ name: '@angular/cli', version: '20.3.13' });
      expect(deps.get('jasmine-core')).toEqual({ name: 'jasmine-core', version: '5.6.0' });
      expect(deps.get('rxjs')).toEqual({ name: 'rxjs', version: '7.8.2' });
      expect(deps.get('zone.js')).toEqual({ name: 'zone.js', version: '0.15.1' });
    });

    it('should return empty map for empty stdout', () => {
      expect(parseBunDependencies('').size).toBe(0);
    });

    it('should skip lines that do not match the pattern', () => {
      const stdout = `
project node_modules
├── invalid-line
└── another-invalid
`.trim();
      expect(parseBunDependencies(stdout).size).toBe(0);
    });

    it('should skip workspace: protocol entries', () => {
      const stdout = `
/workspace node_modules (350)
├── @scope/pkg@workspace:packages/pkg
├── app@workspace:app
└── typescript@5.9.3
`.trim();
      const deps = parseBunDependencies(stdout);
      expect(deps.size).toBe(1);
      expect(deps.get('typescript')).toEqual({ name: 'typescript', version: '5.9.3' });
    });
  });

  describe('parseBunError', () => {
    it('should parse JSON missing version error as E404', () => {
      const stdout = JSON.stringify({
        error: 'No matching version found',
        version: '@angular/core@99.99.99',
      });
      expect(parseBunError(stdout)).toEqual({
        code: 'E404',
        summary: 'No matching version found: @angular/core@99.99.99',
      });
    });

    it('should parse JSON missing dist-tag error as E404', () => {
      const stdout = JSON.stringify({
        error: 'Dist-tag not found',
        version: '@angular/core@nonexistent-tag',
      });
      expect(parseBunError(stdout)).toEqual({
        code: 'E404',
        summary: 'Dist-tag not found: @angular/core@nonexistent-tag',
      });
    });

    it('should parse plain-text 404 Not Found output from bun pm view as E404', () => {
      const stderr = `
404 Not Found: https://registry.npmjs.org/@angular%2fnon-existent

 - '@angular/non-existent@latest' does not exist in this registry
`.trim();
      expect(parseBunError(stderr)).toEqual({
        code: 'E404',
        summary: '404 Not Found: https://registry.npmjs.org/@angular%2fnon-existent',
      });
    });

    it('should parse plain-text 401 Unauthorized output from bun pm view as E401', () => {
      const stderr = '401 Unauthorized: https://registry.npmjs.org/@private%2fpkg';
      expect(parseBunError(stderr)).toEqual({
        code: 'E401',
        summary: '401 Unauthorized: https://registry.npmjs.org/@private%2fpkg',
      });
    });

    it('should parse unrecognized JSON error messages as UNKNOWN_ERROR', () => {
      const stdout = JSON.stringify({ error: 'Authentication token not found' });
      expect(parseBunError(stdout)).toEqual({
        code: 'UNKNOWN_ERROR',
        summary: 'Authentication token not found',
      });
    });

    it('should fall back to npm-compatible JSON error objects', () => {
      const stdout = JSON.stringify({ error: { code: 'E403', summary: 'Forbidden' } });
      expect(parseBunError(stdout)).toEqual({
        code: 'E403',
        summary: 'Forbidden',
        detail: undefined,
      });
    });

    it('should not treat successful bun pm view JSON output as an error', () => {
      // A dist-tags object that happens to contain an `error` tag.
      expect(parseBunError(JSON.stringify({ latest: '1.0.0', error: '0.0.1' }))).toBeNull();
      expect(parseBunError(JSON.stringify(['1.0.0', '1.1.0']))).toBeNull();
      expect(parseBunError(JSON.stringify({ name: 'foo', version: '1.0.0' }))).toBeNull();
    });

    it('should not treat successful bun pm ls output as an error', () => {
      const stdout = `
/workspace node_modules (350)
├── @angular/core@21.2.4
└── typescript@5.9.3
`.trim();
      expect(parseBunError(stdout)).toBeNull();
    });

    it('should ignore non-error HTTP status lines', () => {
      expect(parseBunError('304 Not Modified: https://registry.npmjs.org/foo')).toBeNull();
    });

    it('should return null for empty or unrecognized output', () => {
      expect(parseBunError('')).toBeNull();
      expect(parseBunError('some unrelated output')).toBeNull();
    });
  });

  describe('parseYarnModernError', () => {
    it('should parse a missing package from yarn npm info as E404 with detail', () => {
      const stdout = [
        '{"type":"error","name":35,"displayName":"YN0035","indent":"","data":"Package not found"}',
        '{"type":"error","name":35,"displayName":"YN0035","indent":"","data":"  Response Code: 404 (Not Found)"}',
        '{"type":"error","name":35,"displayName":"YN0035","indent":"","data":"  Request Method: GET"}',
        '{"type":"error","name":35,"displayName":"YN0035","indent":"","data":"  Request URL: https://registry.yarnpkg.com/@angular%2fnon-existent"}',
      ].join('\n');
      expect(parseYarnModernError(stdout)).toEqual({
        code: 'E404',
        summary: 'Package not found',
        detail: [
          'Response Code: 404 (Not Found)',
          'Request Method: GET',
          'Request URL: https://registry.yarnpkg.com/@angular%2fnon-existent',
        ].join('\n'),
      });
    });

    it('should strip ANSI color codes and OSC 8 hyperlinks from error lines', () => {
      const stdout = [
        JSON.stringify({
          type: 'error',
          name: 35,
          displayName: 'YN0035',
          indent: '',
          data: '\u001b[31mPackage not found\u001b[39m',
        }),
        JSON.stringify({
          type: 'error',
          name: 35,
          displayName: 'YN0035',
          indent: '',
          data: '  \u001b[38;5;111mResponse Code\u001b[39m: \u001b]8;;https://developer.mozilla.org/en-US/docs/Web/HTTP/Status/404\u0007\u001b[38;5;220m404\u001b[39m (Not Found)\u001b]8;;\u0007',
        }),
      ].join('\n');
      expect(parseYarnModernError(stdout)).toEqual({
        code: 'E404',
        summary: 'Package not found',
        detail: 'Response Code: 404 (Not Found)',
      });
    });

    it('should use the yarn error code when there is no HTTP status', () => {
      const stdout =
        '{"type":"error","name":35,"displayName":"YN0035","indent":"","data":"Request timed out"}';
      expect(parseYarnModernError(stdout)).toEqual({
        code: 'YN0035',
        summary: 'Request timed out',
        detail: undefined,
      });
    });

    it('should omit detail when trailing error lines are empty or whitespace-only', () => {
      const stdout = [
        '{"type":"error","name":35,"displayName":"YN0035","indent":"","data":"Request timed out"}',
        '{"type":"error","name":35,"displayName":"YN0035","indent":"","data":"   "}',
      ].join('\n');
      expect(parseYarnModernError(stdout)).toEqual({
        code: 'YN0035',
        summary: 'Request timed out',
        detail: undefined,
      });
    });

    it('should split multi-line exception stack traces into summary and detail', () => {
      const stdout = JSON.stringify({
        type: 'error',
        name: 1,
        displayName: 'YN0001',
        indent: '',
        data: 'RequestError: getaddrinfo ENOTFOUND registry.yarnpkg.com\n    at GetAddrInfoReqWrap.onlookupall (node:dns:120:26)',
      });
      expect(parseYarnModernError(stdout)).toEqual({
        code: 'YN0001',
        summary: 'RequestError: getaddrinfo ENOTFOUND registry.yarnpkg.com',
        detail: 'at GetAddrInfoReqWrap.onlookupall (node:dns:120:26)',
      });
    });

    it('should fall back to UNKNOWN_ERROR when displayName is empty or missing', () => {
      const stdout =
        '{"type":"error","name":35,"displayName":"","indent":"","data":"Network disabled"}';
      expect(parseYarnModernError(stdout)).toEqual({
        code: 'UNKNOWN_ERROR',
        summary: 'Network disabled',
        detail: undefined,
      });
    });

    it('should provide a fallback summary when error data is empty or whitespace-only', () => {
      const stdout = '{"type":"error","name":35,"displayName":"YN0035","indent":"","data":"   "}';
      expect(parseYarnModernError(stdout)).toEqual({
        code: 'YN0035',
        summary: 'Package manager error: YN0035',
        detail: undefined,
      });
    });

    it('should return null for successful, empty, or unrecognized output', () => {
      expect(parseYarnModernError('{"name":"@angular/core","version":"22.2.4"}')).toBeNull();
      expect(parseYarnModernError('"@angular/core@npm:22.2.4"\n"rxjs@npm:7.8.2"')).toBeNull();
      expect(parseYarnModernError('some unrelated plain-text output')).toBeNull();
      expect(parseYarnModernError('')).toBeNull();
    });
  });

  describe('parseYarnModernDependencies', () => {
    it('should parse yarn info --name-only --json output', () => {
      const stdout = `
"karma@npm:6.4.4"
"rxjs@npm:7.8.2"
"tslib@npm:2.8.1"
"typescript@patch:typescript@npm%3A5.9.3#optional!builtin<compat/typescript>::version=5.9.3&hash=5786d5"
`.trim();

      const deps = parseYarnModernDependencies(stdout);
      expect(deps.size).toBe(4);
      expect(deps.get('karma')).toEqual({ name: 'karma', version: '6.4.4' });
      expect(deps.get('rxjs')).toEqual({ name: 'rxjs', version: '7.8.2' });
      expect(deps.get('tslib')).toEqual({ name: 'tslib', version: '2.8.1' });
      expect(deps.get('typescript')).toEqual({
        name: 'typescript',
        version: '5.9.3',
      });
    });

    it('should handle scoped packages', () => {
      const stdout = '"@angular/core@npm:20.3.15"';
      const deps = parseYarnModernDependencies(stdout);
      expect(deps.get('@angular/core')).toEqual({
        name: '@angular/core',
        version: '20.3.15',
      });
    });

    it('should return empty map for empty stdout', () => {
      expect(parseYarnModernDependencies('').size).toBe(0);
    });
  });

  describe('parsePnpmReleaseAge', () => {
    it('should parse minutes correctly', () => {
      expect(parsePnpmReleaseAge('1440', '10.15.0')).toBe(1440 * 60000);
      expect(parsePnpmReleaseAge(' 10 ', '10.15.0')).toBe(10 * 60000);
    });

    it('should return 0 for undefined/null/empty values when version is < 11', () => {
      expect(parsePnpmReleaseAge('', '10.15.0')).toBe(0);
      expect(parsePnpmReleaseAge('undefined', '10.15.0')).toBe(0);
      expect(parsePnpmReleaseAge('null', '10.15.0')).toBe(0);
    });

    it('should return 1440 minutes for undefined/null/empty values when version is >= 11', () => {
      expect(parsePnpmReleaseAge('', '11.2.0')).toBe(1440 * 60000);
      expect(parsePnpmReleaseAge('undefined', '11.2.0')).toBe(1440 * 60000);
      expect(parsePnpmReleaseAge('null', '11.2.0')).toBe(1440 * 60000);
    });

    it('should return 0 for invalid inputs', () => {
      expect(parsePnpmReleaseAge('abc', '10.15.0')).toBe(0);
    });
  });

  describe('parsePnpmReleaseAgeExclude', () => {
    it('should exclude every version of a listed package', () => {
      const isExcluded = parsePnpmReleaseAgeExclude('["foo", "@scope/bar"]');
      expect(isExcluded('foo', '1.0.0')).toBeTrue();
      expect(isExcluded('@scope/bar', '2.0.0-rc.0')).toBeTrue();
      expect(isExcluded('foobar', '1.0.0')).toBeFalse();
      expect(isExcluded('@scope/baz', '1.0.0')).toBeFalse();
    });

    it('should match name patterns', () => {
      const isExcluded = parsePnpmReleaseAgeExclude('["@scope/*", "lib-?"]');
      expect(isExcluded('@scope/bar', '1.0.0')).toBeTrue();
      expect(isExcluded('lib-a', '1.0.0')).toBeTrue();
      expect(isExcluded('lib-ab', '1.0.0')).toBeFalse();
      expect(isExcluded('@other/bar', '1.0.0')).toBeFalse();
    });

    it('should only exclude the listed versions of a package', () => {
      const isExcluded = parsePnpmReleaseAgeExclude('["foo@1.0.0 || 1.0.1", "@scope/bar@2.0.0"]');
      expect(isExcluded('foo', '1.0.0')).toBeTrue();
      expect(isExcluded('foo', '1.0.1')).toBeTrue();
      expect(isExcluded('foo', '1.0.2')).toBeFalse();
      expect(isExcluded('@scope/bar', '2.0.0')).toBeTrue();
      expect(isExcluded('@scope/bar', '2.0.1')).toBeFalse();
    });

    it('should ignore build metadata in exact versions', () => {
      const isExcluded = parsePnpmReleaseAgeExclude('["foo@1.0.0+build.1", "bar@1.0.0"]');
      expect(isExcluded('foo', '1.0.0')).toBeTrue();
      expect(isExcluded('bar', '1.0.0+build.1')).toBeTrue();
      expect(isExcluded('bar', '1.0.1+build.1')).toBeFalse();
    });

    it('should only exclude the listed versions of a name pattern', () => {
      const isExcluded = parsePnpmReleaseAgeExclude('["@scope/tool-*@1.0.0 || 2.0.0"]');
      expect(isExcluded('@scope/tool-a', '1.0.0')).toBeTrue();
      expect(isExcluded('@scope/tool-b', '2.0.0')).toBeTrue();
      expect(isExcluded('@scope/tool-a', '1.5.0')).toBeFalse();
      expect(isExcluded('@scope/other', '1.0.0')).toBeFalse();
    });

    it('should match regular expression characters in names literally', () => {
      const isExcluded = parsePnpmReleaseAgeExclude('["zone.js"]');
      expect(isExcluded('zone.js', '1.0.0')).toBeTrue();
      expect(isExcluded('zonexjs', '1.0.0')).toBeFalse();
    });

    it('should exclude nothing for invalid version specifiers', () => {
      const isExcluded = parsePnpmReleaseAgeExclude('["foo@^1.0.0", "bar@"]');
      expect(isExcluded('foo', '1.0.0')).toBeFalse();
      expect(isExcluded('bar', '1.0.0')).toBeFalse();
    });

    it('should accept a single string value', () => {
      const isExcluded = parsePnpmReleaseAgeExclude('"foo"');
      expect(isExcluded('foo', '1.0.0')).toBeTrue();
    });

    it('should exclude nothing when the setting is not set', () => {
      expect(parsePnpmReleaseAgeExclude('')('foo', '1.0.0')).toBeFalse();
      expect(parsePnpmReleaseAgeExclude('undefined')('foo', '1.0.0')).toBeFalse();
      expect(parsePnpmReleaseAgeExclude('null')('foo', '1.0.0')).toBeFalse();
      expect(parsePnpmReleaseAgeExclude('[]')('foo', '1.0.0')).toBeFalse();
    });
  });

  describe('parseYarnReleaseAge', () => {
    it('should parse duration units correctly', () => {
      expect(parseYarnReleaseAge('3d', '3.6.0')).toBe(3 * 86400000);
      expect(parseYarnReleaseAge('24h', '3.6.0')).toBe(24 * 3600000);
      expect(parseYarnReleaseAge('30m', '3.6.0')).toBe(30 * 60000);
      expect(parseYarnReleaseAge('60s', '3.6.0')).toBe(60000);
      expect(parseYarnReleaseAge('1w', '3.6.0')).toBe(604800000);
    });

    it('should parse raw numbers as minutes', () => {
      expect(parseYarnReleaseAge('3', '3.6.0')).toBe(3 * 60000);
      expect(parseYarnReleaseAge('60', '3.6.0')).toBe(60 * 60000);
    });

    it('should return 0 for undefined/null/empty values when version is < 4', () => {
      expect(parseYarnReleaseAge('', '3.6.0')).toBe(0);
      expect(parseYarnReleaseAge('undefined', '3.6.0')).toBe(0);
      expect(parseYarnReleaseAge('null', '3.6.0')).toBe(0);
    });

    it('should return 1440 minutes for undefined/null/empty values when version is >= 4', () => {
      expect(parseYarnReleaseAge('', '4.1.0')).toBe(1440 * 60000);
      expect(parseYarnReleaseAge('undefined', '4.1.0')).toBe(1440 * 60000);
      expect(parseYarnReleaseAge('null', '4.1.0')).toBe(1440 * 60000);
    });
  });

  describe('parseNpmBeforeDate', () => {
    it('should parse date string and convert to age limit', () => {
      const tenDaysAgo = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();
      const age = parseNpmBeforeDate(tenDaysAgo);
      expect(age).toBeGreaterThanOrEqual(10 * 24 * 60 * 60 * 1000 - 1000);
      expect(age).toBeLessThanOrEqual(10 * 24 * 60 * 60 * 1000 + 1000);
    });

    it('should return 0 for undefined/null/empty values', () => {
      expect(parseNpmBeforeDate('')).toBe(0);
      expect(parseNpmBeforeDate('undefined')).toBe(0);
      expect(parseNpmBeforeDate('null')).toBe(0);
    });
  });

  describe('parseNpmReleaseAge', () => {
    const day = 86400000;

    it('should convert min-release-age days to milliseconds', () => {
      expect(
        parseNpmReleaseAge('; "project" config from /project/.npmrc\nmin-release-age = 3'),
      ).toBe(3 * day);
    });

    it('should prefer before within the same source, regardless of key order', () => {
      const date = new Date(Date.now() - 10 * day).toISOString();
      const header = '; "project" config from /project/.npmrc';
      for (const entries of [
        ['min-release-age = 3', `before = "${date}"`],
        [`before = "${date}"`, 'min-release-age = 3'],
      ]) {
        const age = parseNpmReleaseAge([header, ...entries].join('\n'));
        expect(age).toBeGreaterThanOrEqual(10 * day - 1000);
        expect(age).toBeLessThanOrEqual(10 * day + 1000);
      }
    });

    it('should prefer min-release-age from a higher priority source over before', () => {
      const date = new Date(Date.now() - 10 * day).toISOString();
      const output = [
        '; "user" config from /home/user/.npmrc',
        `before = "${date}"`,
        '; min-release-age = 5 ; overridden by project',
        '; "project" config from /project/.npmrc',
        'min-release-age = 3',
      ].join('\n');
      expect(parseNpmReleaseAge(output)).toBe(3 * day);
    });

    it('should prefer before from a higher priority source over min-release-age', () => {
      const date = new Date(Date.now() - 10 * day).toISOString();
      const output = [
        '; "project" config from /project/.npmrc',
        'min-release-age = 3',
        '; "env" config from environment',
        `before = "${date}"`,
      ].join('\n');
      const age = parseNpmReleaseAge(output);
      expect(age).toBeGreaterThanOrEqual(10 * day - 1000);
      expect(age).toBeLessThanOrEqual(10 * day + 1000);
    });

    it('should retain a lower priority age when the higher priority value is null', () => {
      const output = [
        '; "user" config from /home/user/.npmrc',
        '; min-release-age = 5 ; overridden by project',
        '; "project" config from /project/.npmrc',
        'min-release-age = null',
      ].join('\n');
      expect(parseNpmReleaseAge(output)).toBe(5 * day);
    });

    it('should clear the age when before is explicitly null or the age is zero', () => {
      const header = '; "user" config from /home/user/.npmrc\nmin-release-age = 5';
      const project = '; "project" config from /project/.npmrc';
      expect(parseNpmReleaseAge([header, project, 'before = null'].join('\n'))).toBe(0);
      expect(
        parseNpmReleaseAge(
          [
            '; "user" config from /home/user/.npmrc',
            '; min-release-age = 5 ; overridden by project',
            project,
            'min-release-age = 0',
          ].join('\n'),
        ),
      ).toBe(0);
    });

    it('should return zero for empty, invalid, or unsupported values', () => {
      expect(parseNpmReleaseAge('')).toBe(0);
      expect(parseNpmReleaseAge('min-release-age = "unknown"')).toBe(0);
      expect(parseNpmReleaseAge('min-release-age = -1')).toBe(0);
      expect(parseNpmReleaseAge('before = "invalid date"')).toBe(0);
    });
  });
});
