#!/usr/bin/env node
// Package PATH entrypoint; the plugin bundles the shared classifier.
import { main } from '../plugins/repo-tools/scripts/repo-pr-status.mjs';

process.exitCode = main(process.argv.slice(2));
