/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

export function formatSize(size: number): string {
  if (size <= 0) {
    return '0 bytes';
  }

  // Percentage-based budgets can differ from the bundle size by a fraction of a byte.
  if (size < 1) {
    return '< 1 byte';
  }

  const abbreviations = ['bytes', 'kB', 'MB', 'GB'];
  const index = Math.floor(Math.log(size) / Math.log(1000));
  const roundedSize = size / Math.pow(1000, index);
  // bytes don't have a fraction
  const fractionDigits = index === 0 ? 0 : 2;

  return `${roundedSize.toFixed(fractionDigits)} ${abbreviations[index]}`;
}
