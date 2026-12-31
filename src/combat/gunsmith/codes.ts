import type { WeaponBuild, SlotId } from '../types';
import { ALL_SLOTS } from '../types';
import { getWeaponDef, WEAPONS } from '../weapons';
import { getAttachmentsForSlot, SKINS } from '../attachments';
import { sanitizeBuild } from './pipeline';
import { encodeBase32Bytes, decodeBase32 } from '../../core/math';
import type { ClassId } from '../../core/settings';

function checksumByte(bytes: number[]): number {
  let c = 0xa7;
  for (let i = 0; i < bytes.length; i++) {
    c ^= (bytes[i] + i * 37) & 0xff;
    c = ((c << 3) | (c >>> 5)) & 0xff;
  }
  return c;
}

// Deterministic slot option list independent of class so codes are universal
function codeOptions(slot: SlotId, weaponId: string) {
  const def = getWeaponDef(weaponId);
  return getAttachmentsForSlot(slot, def, undefined);
}

/**
 * Encodes build into compact code like "WZ-M4A1-8Q2F9K4M7P"
 */
export function encodeBuildCode(build: WeaponBuild): string {
  const clean = sanitizeBuild(build);
  const def = getWeaponDef(clean.weaponId);

  // Pack 9 slots * 4 bits = 36 bits + 3 bits skin = 39 bits into 5 bytes (big-endian bitstream)
  let bitBuf = 0;
  let bitCount = 0;
  const bytes: number[] = [];
  const pushBits = (val: number, n: number) => {
    bitBuf = (bitBuf << n) | (val & ((1 << n) - 1));
    bitCount += n;
    while (bitCount >= 8) {
      bytes.push((bitBuf >>> (bitCount - 8)) & 0xff);
      bitCount -= 8;
    }
  };

  for (const slot of ALL_SLOTS) {
    const opts = codeOptions(slot, def.id);
    let idx = opts.findIndex((o) => o.id === clean.attachments[slot]);
    if (idx < 0) idx = 0;
    pushBits(idx, 4);
  }
  const skinIdx = Math.max(0, SKINS.findIndex((s) => s.id === clean.skin));
  pushBits(skinIdx, 3);
  if (bitCount > 0) {
    bytes.push((bitBuf << (8 - bitCount)) & 0xff);
  }

  const raw = [WEAPONS.indexOf(def), ...bytes];
  const chk = checksumByte(raw);
  const encoded = encodeBase32Bytes([...bytes, chk]); // 6 bytes -> 10 base32 chars
  return `WZ-${def.id}-${encoded}`;
}

export interface DecodeResult {
  ok: boolean;
  build?: WeaponBuild;
  error?: string;
}

export function decodeBuildCode(code: string, classId?: ClassId): DecodeResult {
  const trimmed = code.trim().toUpperCase();
  if (!trimmed.startsWith('WZ-')) return { ok: false, error: '改枪码格式错误：应以 WZ- 开头' };
  const parts = trimmed.split('-');
  if (parts.length < 3) return { ok: false, error: '改枪码不完整，缺少分段' };
  const weaponKey = parts[1];
  const payloadStr = parts.slice(2).join('');
  const def = WEAPONS.find((w) => w.id.toUpperCase() === weaponKey || w.name.toUpperCase() === weaponKey);
  if (!def) return { ok: false, error: `未知枪械型号：${weaponKey}` };

  const bytes = decodeBase32(payloadStr);
  if (!bytes || bytes.length !== 6) return { ok: false, error: '改枪码校验段长度无效' };
  const payload = bytes.slice(0, 5);
  const chk = bytes[5];
  if (checksumByte([WEAPONS.indexOf(def), ...payload]) !== chk) {
    return { ok: false, error: '改枪码校验失败，代码可能被改动或不完整' };
  }

  // Unpack bits
  let bitPos = 0;
  const readBits = (n: number): number => {
    let val = 0;
    for (let i = 0; i < n; i++) {
      const byteIdx = Math.floor(bitPos / 8);
      const bitIdx = 7 - (bitPos % 8);
      val = (val << 1) | ((payload[byteIdx] >>> bitIdx) & 1);
      bitPos++;
    }
    return val;
  };

  const attachments = { ...buildEmptyAttachments() };
  for (const slot of ALL_SLOTS) {
    const idx = readBits(4);
    const opts = codeOptions(slot, def.id);
    if (idx >= opts.length) return { ok: false, error: `改枪码包含超出范围的${slot}配件索引` };
    attachments[slot] = opts[idx].id;
  }
  const skinIdx = readBits(3);
  if (skinIdx >= SKINS.length) return { ok: false, error: '改枪码涂装编号无效' };

  const rawBuild: WeaponBuild = { weaponId: def.id, attachments, skin: SKINS[skinIdx].id };
  return { ok: true, build: sanitizeBuild(rawBuild, classId) };
}

function buildEmptyAttachments(): Record<SlotId, string> {
  return {
    muzzle: '', barrel: '', underbarrel: '', optic: '', tactical: '',
    magazine: '', stock: '', grip: '', ammo: '',
  };
}
