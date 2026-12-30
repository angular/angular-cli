/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import { expectTransformation } from '../test-helpers';

describe('Jasmine to Vitest Transformer - transformDoneCallback', () => {
  const testCases = [
    {
      description: 'should flag a done callback inside a timer for manual migration',
      input: `
          it('should do something async', (done) => {
            setTimeout(() => {
              expect(true).toBe(true);
              done();
            }, 100);
          });
        `,
      expected: `
          // TODO: vitest-migration: The 'done' callback was used in an unhandled way. Please migrate manually.
          it('should do something async', (done) => {
            setTimeout(() => {
              expect(true).toBe(true);
              done();
            }, 100);
          });
        `,
    },
    {
      description: 'should transform a promise chain with a done callback to await',
      input: `
          beforeEach((done) => {
            service.init().then(() => done());
          });
        `,
      expected: `
          beforeEach(async () => {
            await service.init().then(() => {});
          });
        `,
    },
    {
      description: 'should transform done.fail() to throw new Error()',
      input: `
          it('should fail', (done) => {
            done.fail('it failed');
          });
        `,
      expected: `
          it('should fail', async () => {
            throw new Error('it failed');
          });
        `,
    },
    {
      description: 'should transform an `afterEach` block with a done callback',
      input: 'afterEach((done) => { promise.then(done); });',
      expected: 'afterEach(async () => { await promise; });',
    },
    {
      description: 'should transform a test with a function(done) signature',
      input: `
          it('should work with a function expression', function(done) {
            done();
          });
        `,
      expected: `
          it('should work with a function expression', async function() {});
        `,
    },
    {
      description: 'should transform done.fail() without a message',
      input: `it('fails', (done) => { done.fail(); });`,
      expected: `it('fails', async () => { throw new Error(); });`,
    },
    {
      description: 'should preserve a rejection handler passed alongside done in then',
      input: `
          it('loads the data', (done) => {
            loadData().then(done, (error) => {
              expect(error).toBe(expectedError);
            });
          });
        `,
      expected: `
          // TODO: vitest-migration: The 'done' callback was used in an unhandled way. Please migrate manually.
          it('loads the data', (done) => {
            loadData().then(done, (error) => {
              expect(error).toBe(expectedError);
            });
          });
        `,
    },
    {
      description: 'should handle promise rejections via catch',
      input: `
          it('should handle promise rejections via catch', (done) => {
            myPromise.catch(done.fail);
          });
        `,
      expected: `
          it('should handle promise rejections via catch', async () => {
            await myPromise;
          });
        `,
    },
    {
      description: 'should flag a nested callback with a custom done name',
      input: `
          it('should work with a custom done name', (finish) => {
            setTimeout(() => {
              finish();
            }, 100);
          });
        `,
      expected: `
          // TODO: vitest-migration: The 'done' callback was used in an unhandled way. Please migrate manually.
          it('should work with a custom done name', (finish) => {
            setTimeout(() => {
              finish();
            }, 100);
          });
        `,
    },
    {
      description: 'should keep the done parameter when a nested done.fail cannot be migrated',
      input: `
          beforeEach((done) => {
            service.onError(function (error) { done.fail(error); });
            service.init().then(done);
          });
        `,
      expected: `
          // TODO: vitest-migration: The 'done' callback was used in an unhandled way. Please migrate manually.
          beforeEach((done) => {
            service.onError(function (error) { done.fail(error); });
            service.init().then(done);
          });
        `,
    },
    {
      description: 'should handle done in a finally block',
      input: `
          it('should handle done in a finally block', (done) => {
            try {
              // some logic
            } finally {
              done();
            }
          });
        `,
      expected: `
          it('should handle done in a finally block', async () => {
            try {
              // some logic
            } finally {}
          });
        `,
    },
    {
      description: 'should not transform a function with a parameter that is not a done callback',
      input: `
          it('should not transform a function with a parameter that is not a done callback', (value) => {
            expect(value).toBe(true);
          });
        `,
      expected: `
          // TODO: vitest-migration: The 'done' callback was used in an unhandled way. Please migrate manually.
          it('should not transform a function with a parameter that is not a done callback', (value) => {
            expect(value).toBe(true);
          });
        `,
    },
    {
      description: 'should handle a .then() call with a multi-statement body',
      input: `
          it('should handle a complex then', (done) => {
            let myValue = false;
            myPromise.then(() => {
              myValue = true;
              done();
            });
          });
        `,
      expected: `
          it('should handle a complex then', async () => {
            let myValue = false;
            await myPromise.then(() => {
              myValue = true;
            });
          });
        `,
    },
    {
      description: 'should add a TODO for unhandled done usage',
      input: `
          it('should do something with helper', (done) => {
            someHelper(done);
          });
        `,
      expected: `
          // TODO: vitest-migration: The 'done' callback was used in an unhandled way. Please migrate manually.
          it('should do something with helper', (done) => {
            someHelper(done);
          });
        `,
    },
    {
      description: 'should transform a focused test (fit) with a done callback',
      input: `
          fit('should do something async', (done) => {
            service.init().then(() => done());
          });
        `,
      expected: `
          it.only('should do something async', async () => {
            await service.init().then(() => {});
          });
        `,
    },
    {
      description: 'should transform a skipped test (xit) with a done callback',
      input: `
          xit('should do something async', (done) => {
            done.fail('it failed');
          });
        `,
      expected: `
          it.skip('should do something async', async () => {
            throw new Error('it failed');
          });
        `,
    },
  ];

  testCases.forEach(({ description, input, expected }) => {
    it(description, async () => {
      await expectTransformation(input, expected);
    });
  });

  for (const statement of [
    'done(verifyResult());',
    'promise.then(() => { logResult(); done(verifyResult()); });',
    'promise.catch(() => done(verifyResult()));',
    'promise.catch(() => { done(verifyResult()); });',
  ]) {
    it(`should preserve the argument to done in ${statement}`, async () => {
      const input = `it('checks the result', (done) => { ${statement} });`;
      await expectTransformation(
        input,
        `// TODO: vitest-migration: The 'done' callback was used in an unhandled way. Please migrate manually.
         ${input}`,
      );
    });
  }
});

describe('transformPending', () => {
  const testCases = [
    {
      description: 'should transform a test with pending() to it.skip()',
      input: `
          it('is a work in progress', () => {
            pending('Not yet implemented');
          });
        `,
      expected: `
          it.skip('is a work in progress', () => {
            // TODO: vitest-migration: The pending() function was converted to a skipped test (\`it.skip\`). See: https://vitest.dev/api/vi.html#it-skip
            // pending('Not yet implemented');
          });
        `,
    },
    {
      description: 'should transform a test with pending() using function keyword',
      input: `
          it('is a work in progress', function() {
            pending('Not yet implemented');
          });
        `,
      expected: `
          it.skip('is a work in progress', function() {
            // TODO: vitest-migration: The pending() function was converted to a skipped test (\`it.skip\`). See: https://vitest.dev/api/vi.html#it-skip
            // pending('Not yet implemented');
          });
        `,
    },
    {
      description: 'should transform a focused test (fit) with pending() to it.skip()',
      input: `
          fit('is a work in progress', () => {
            pending('Not yet implemented');
          });
        `,
      expected: `
          it.skip('is a work in progress', () => {
            // TODO: vitest-migration: The pending() function was converted to a skipped test (\`it.skip\`). See: https://vitest.dev/api/vi.html#it-skip
            // pending('Not yet implemented');
          });
        `,
    },
    {
      description: 'should comment out pending() in a skipped test (xit)',
      input: `
          xit('is a work in progress', () => {
            pending('Not yet implemented');
          });
        `,
      expected: `
          it.skip('is a work in progress', () => {
            // TODO: vitest-migration: The pending() function was converted to a skipped test (\`it.skip\`). See: https://vitest.dev/api/vi.html#it-skip
            // pending('Not yet implemented');
          });
        `,
    },
  ];

  testCases.forEach(({ description, input, expected }) => {
    it(description, async () => {
      await expectTransformation(input, expected);
    });
  });
});

describe('transformFocusedAndSkippedTests', () => {
  const testCases = [
    {
      description: 'should transform fdescribe to describe.only',
      input: `fdescribe('My Suite', () => {});`,
      expected: `describe.only('My Suite', () => {});`,
    },
    {
      description: 'should transform fit to it.only',
      input: `fit('My Test', () => {});`,
      expected: `it.only('My Test', () => {});`,
    },
    {
      description: 'should transform xdescribe to describe.skip',
      input: `xdescribe('My Suite', () => {});`,
      expected: `describe.skip('My Suite', () => {});`,
    },
    {
      description: 'should transform xit to it.skip',
      input: `xit('My Test', () => {});`,
      expected: `it.skip('My Test', () => {});`,
    },
  ];

  testCases.forEach(({ description, input, expected }) => {
    it(description, async () => {
      await expectTransformation(input, expected);
    });
  });
});
