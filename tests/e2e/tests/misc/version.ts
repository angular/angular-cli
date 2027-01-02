import assert from 'node:assert/strict';
import { deleteFile } from '../../utils/fs';
import { ng } from '../../utils/process';

export default async function () {
  const { stdout: commandOutput } = await ng('version');

  assert.doesNotMatch(commandOutput, /outside an Angular workspace/);

  if (commandOutput.includes(process.versions.node + ' (Unsupported)')) {
    throw new Error('Node version should not show unsupported entry');
  }

  if (commandOutput.includes('Warning: The current version of Node ')) {
    throw new Error('Node support warning should not be shown');
  }

  // Separate the notice by exactly one blank line, with or without a package table.
  const outsideWorkspace = /\S\n\nRunning outside an Angular workspace\.\n$/;

  await deleteFile('angular.json');
  assert.match((await ng('version')).stdout, outsideWorkspace);

  // Doesn't fail outside a project.
  process.chdir('/');
  assert.match((await ng('version')).stdout, outsideWorkspace);
}
