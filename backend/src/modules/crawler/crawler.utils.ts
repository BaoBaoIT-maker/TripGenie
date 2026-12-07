/**
 * Utility helpers cho Crawler & Import module
 */
import { normalizeVietnamese as normalizeBase } from '../../common/utils/string.util';

export const normalizeVietnamese = (str: string): string =>
  normalizeBase(str).replace(/đ/g, 'd');
