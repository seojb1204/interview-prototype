import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pulsePairs } from '../fixtures/av-metrics.mjs';

test('동기 검사에서 누락된 첫 프레임을 1초 뒤 펄스에 중복 연결하지 않는다',() => {
  const { delta,missing } = pulsePairs([.65,1.65,2.65,3.65],[1.612,2.68,3.633],4);
  assert.deepEqual(missing,[.65]);
  assert.deepEqual(delta.map(Math.round),[-38,30,-17]);
});

test('경계에서 잘린 펄스와 중간에 소실된 신호를 구분한다',() => {
  const { delta,missing } = pulsePairs([.02,1.02,2.02,3.02,4.02],[.1,1.05,3.12],4.1);
  assert.deepEqual(missing,[2.02]);
  assert.deepEqual(delta.map(Math.round),[30,100]);
});
