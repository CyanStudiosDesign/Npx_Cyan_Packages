#!/usr/bin/env node
const { Command } = require('commander');
const program = new Command();
require('../lib/commands/ui')(program);
require('../lib/commands/backend')(program);
program.parseAsync(process.argv).catch(error => {
  console.error(`Error: ${error.message}`);
  process.exitCode = 1;
});
