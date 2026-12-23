import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ES module without type declarations
import { parseLine } from '../../tools/logger-gateway/gateway.mjs';

describe('logger gateway line parser', () => {
  it('extracts the snapshot from a console line with a prompt', () => {
    const line = 'MoTech> {"id":"MT3PL-1","ts":1798056717,"valid":1,"v":[231.2,229.8,232.5],"alarms":0}';
    expect(parseLine(line)).toMatchObject({ id: 'MT3PL-1', ts: 1798056717 });
  });
  it('ignores prompts, acknowledgements, broken JSON and arrays', () => {
    for (const l of ['MoTech> ', 'OK', '{"ts":1,"v":[1,1,1]', '[{"ts":1,"v":[]}]', '{"hello":1}', '']) expect(parseLine(l)).toBeNull();
  });
});
