/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import { resolve } from 'node:path';
import { FileReferenceTracker } from './file-reference-tracker';

describe('FileReferenceTracker', () => {
  const component = resolve('/src/app.ts');
  const template = resolve('/src/app.html');

  it('restores references removed by the most recent update', () => {
    const tracker = new FileReferenceTracker();
    tracker.add(component, [template]);

    expect(tracker.update(new Set([template]))).toEqual(new Set([template, component]));
    expect([...tracker.referencedFiles]).toEqual([]);

    tracker.restore(component);
    expect([...tracker.referencedFiles]).toEqual([template]);
    expect(tracker.update(new Set([template]))).toContain(component);
  });

  it('does not restore references removed by an earlier update', () => {
    const tracker = new FileReferenceTracker();
    tracker.add(component, [template]);
    tracker.update(new Set([template]));
    tracker.update(new Set());

    tracker.restore(component);
    expect([...tracker.referencedFiles]).toEqual([]);
  });
});
