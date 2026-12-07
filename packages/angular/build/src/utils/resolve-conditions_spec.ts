/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import { getPackageConditions } from './resolve-conditions';

describe('getPackageConditions', () => {
  it('should add the development defaults when there are no custom conditions', () => {
    expect(getPackageConditions({ customConditions: undefined, optimization: false })).toEqual([
      'es2015',
      'es2020',
      'module',
      'development',
    ]);
  });

  it('should add the production defaults when scripts are optimized', () => {
    expect(getPackageConditions({ customConditions: undefined, optimization: true })).toEqual([
      'es2015',
      'es2020',
      'module',
      'production',
    ]);
  });

  it('should replace the defaults with the custom conditions', () => {
    expect(
      getPackageConditions({ customConditions: ['my-condition'], optimization: false }),
    ).toEqual(['es2015', 'es2020', 'my-condition']);
  });

  it('should replace the defaults with an empty list of custom conditions', () => {
    expect(getPackageConditions({ customConditions: [], optimization: false })).toEqual([
      'es2015',
      'es2020',
    ]);
  });

  it('should add the platform condition', () => {
    expect(
      getPackageConditions({ platform: 'browser', customConditions: [], optimization: false }),
    ).toEqual(['es2015', 'es2020', 'browser']);
    expect(
      getPackageConditions({ platform: 'node', customConditions: [], optimization: false }),
    ).toEqual(['es2015', 'es2020', 'node']);
  });

  it('should add the linked framework condition', () => {
    expect(
      getPackageConditions({
        frameworkVersion: '21.0.0',
        customConditions: undefined,
        optimization: true,
      }),
    ).toEqual(['es2015', 'es2020', 'angular:linked-21.0.0', 'module', 'production']);
  });
});
