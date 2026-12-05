#!/usr/bin/env node
import { brand } from '../../contracts/src/brand/index.mjs';

process.stdout.write(`${brand.cliName}\n`);
