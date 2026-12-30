/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

describe('environment-options', () => {
  const originalAnalytics = process.env['NG_CLI_ANALYTICS'];
  const originalDoNotTrack = process.env['DO_NOT_TRACK'];
  let importId = 0;

  function setEnv(name: string, value: string | undefined): void {
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
  }

  async function loadAnalyticsDisabled(): Promise<boolean> {
    const mod: typeof import('./environment-options') = await import(
      `./environment-options.js?test=${importId++}`
    );

    return mod.analyticsDisabled;
  }

  afterEach(() => {
    setEnv('NG_CLI_ANALYTICS', originalAnalytics);
    setEnv('DO_NOT_TRACK', originalDoNotTrack);
  });

  describe('analyticsDisabled', () => {
    const cases: Array<{
      label: string;
      ngCliAnalytics?: string;
      doNotTrack?: string;
      expected: boolean;
    }> = [
      { label: 'neither variable is set', expected: false },
      { label: 'DO_NOT_TRACK is 1', doNotTrack: '1', expected: true },
      { label: 'DO_NOT_TRACK is true', doNotTrack: 'true', expected: true },
      { label: 'DO_NOT_TRACK is 0', doNotTrack: '0', expected: false },
      { label: 'DO_NOT_TRACK is false', doNotTrack: 'false', expected: false },
      {
        label: 'NG_CLI_ANALYTICS is false and DO_NOT_TRACK is 0',
        ngCliAnalytics: 'false',
        doNotTrack: '0',
        expected: true,
      },
      {
        label: 'NG_CLI_ANALYTICS is true and DO_NOT_TRACK is 1',
        ngCliAnalytics: 'true',
        doNotTrack: '1',
        expected: true,
      },
    ];

    for (const { label, ngCliAnalytics, doNotTrack, expected } of cases) {
      it(`returns ${expected} when ${label}`, async () => {
        setEnv('NG_CLI_ANALYTICS', ngCliAnalytics);
        setEnv('DO_NOT_TRACK', doNotTrack);

        expect(await loadAnalyticsDisabled()).toBe(expected);
      });
    }
  });
});
