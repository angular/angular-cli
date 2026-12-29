/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import { join, resolve, sep } from 'node:path';
import { OnDemandTransformState } from './on-demand-transform-state';

describe('OnDemandTransformState', () => {
  const root = resolve('/project');

  it('shares an in-progress transform across non-normalized paths for the same file', async () => {
    const state = new OnDemandTransformState();
    const file = join(root, 'src', 'app', 'app.ts');
    // `path.join` would normalize the path
    const nonNormalized = [root, 'src', 'app', '..', 'app', 'app.ts'].join(sep);

    let finish!: (value: string) => void;
    const action1 = jasmine
      .createSpy('action1')
      .and.returnValue(new Promise<string>((res) => (finish = res)));
    const action2 = jasmine.createSpy('action2').and.resolveTo('second');

    const first = state.transform(file, action1);
    const second = state.transform(nonNormalized, action2);
    finish('first');

    expect(await Promise.all([first, second])).toEqual(['first', 'first']);
    expect(action1).toHaveBeenCalledTimes(1);
    expect(action2).not.toHaveBeenCalled();
  });

  it('invalidates the owning component when a stylesheet linked from an external template changes', () => {
    const state = new OnDemandTransformState();
    const component = join(root, 'src', 'app.component.ts');
    const template = join(root, 'src', 'app.component.html');
    const linkedStyle = join(root, 'src', 'linked.scss');

    state.recordFile(component, { watchFiles: [template], parseWarnings: [] });
    state.recordResult(linkedStyle, template, { warnings: [{ text: 'style warn' }] });

    const invalidated = state.invalidate([linkedStyle]);

    expect(invalidated).toContain(template);
    expect(invalidated).toContain(component);
    expect(state.collect({}, [component]).results).toEqual([]);
  });

  it('invalidates the same files regardless of the order in which they were recorded', () => {
    const template = join(root, 'src', 'a.html');
    const component = join(root, 'src', 'a.ts');
    const dependent = join(root, 'src', 'b.ts');
    const files: [string, string[]][] = [
      [component, [template]],
      [dependent, [component]],
    ];

    for (const order of [files, [...files].reverse()]) {
      const state = new OnDemandTransformState();
      for (const [file, watchFiles] of order) {
        state.recordFile(file, { watchFiles, parseWarnings: [] });
      }

      expect(state.invalidate([template])).toEqual(new Set([template, component]));
    }
  });
});
