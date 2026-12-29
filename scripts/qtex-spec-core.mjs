/**
 * q.tex 规范检查与修复共用核心（ESM 薄包装）
 * 单一真源：runtime/v1/lib/host/qtex-spec.cjs
 * 禁止在此复制规则或修复算子，避免与写库流程漂移。
 */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const core = require('../runtime/v1/lib/host/qtex-spec.cjs');

export const DEFAULT_BANK = core.DEFAULT_BANK;
export const OPTION_ALIASES = core.OPTION_ALIASES;
export const BAD_ROMAN = core.BAD_ROMAN;
export const lineOf = core.lineOf;
export const snippet = core.snippet;
export const bracedArg = core.bracedArg;
export const isInComment = core.isInComment;
export const findCmd = core.findCmd;
export const findEnv = core.findEnv;
export const figBlocks = core.figBlocks;
export const hasBlankAround = core.hasBlankAround;
export const classify = core.classify;
export const isLetters = core.isLetters;
export const isSourceOpt = core.isSourceOpt;
export const RULES = core.RULES;
export const FIXERS = core.FIXERS;
export const buildContext = core.buildContext;
export const checkText = core.checkText;
export const repairQtexText = core.repairQtexText;
