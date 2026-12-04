/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import { getDefaultConditions, resolveCustomConditions } from './resolve-conditions';

describe('getDefaultConditions', () => {
  it('should use the development condition when scripts are not optimized', () => {
    expect(getDefaultConditions(false)).toEqual(['module', 'development']);
  });

  it('should use the production condition when scripts are optimized', () => {
    expect(getDefaultConditions(true)).toEqual(['module', 'production']);
  });
});

describe('resolveCustomConditions', () => {
  it('should return undefined when conditions are not set', () => {
    expect(resolveCustomConditions({})).toBeUndefined();
  });

  it('should return the custom conditions', () => {
    expect(resolveCustomConditions({ conditions: ['my-condition'] })).toEqual(['my-condition']);
  });

  it('should keep an empty list of conditions', () => {
    expect(resolveCustomConditions({ conditions: [] })).toEqual([]);
  });

  it('should ignore values that are not strings', () => {
    expect(resolveCustomConditions({ conditions: ['my-condition', 1, null] })).toEqual([
      'my-condition',
    ]);
  });
});
