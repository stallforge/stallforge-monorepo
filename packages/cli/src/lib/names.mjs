// Package names and the command name come from the brand module; no other source file writes them.
import { brand } from '#contracts/brand';

export const SDK_PACKAGE = `${brand.packageScope}/plugin-sdk`;
export const TEMPLATE_PACKAGE = `${brand.packageScope}/plugin-template`;
export const CLI_PACKAGE = `${brand.packageScope}/cli`;
export const CLI_NAME = brand.cliName;
