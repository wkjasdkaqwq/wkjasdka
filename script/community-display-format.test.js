const test = require('node:test');
const assert = require('node:assert/strict');
const { DEFAULT_DISPLAY_FORMAT, normalize, formatDate, formatTime, formatDateTime } = require('./community-display-format');

test('display format accepts only the documented enum values', () => {
  assert.deepEqual(normalize(DEFAULT_DISPLAY_FORMAT), { ...DEFAULT_DISPLAY_FORMAT });
  assert.equal(normalize({ ...DEFAULT_DISPLAY_FORMAT, dateOrder: 'invalid' }), null);
  assert.equal(normalize(null), null);
});

test('date formatter applies selected order and separator independent of locale ordering', () => {
  const date = new Date('2024-09-06T12:30:00Z');
  assert.equal(formatDate(date, 'en-GB', { ...DEFAULT_DISPLAY_FORMAT, dateOrder: 'DMY', monthDisplay: '2-digit', dateSeparator: 'slash' }, 'UTC'), '6/09/2024');
  assert.equal(formatDate(date, 'en-GB', { ...DEFAULT_DISPLAY_FORMAT, dateOrder: 'YMD', monthDisplay: 'long', dateSeparator: 'hyphen' }, 'UTC'), '2024-September-6');
});

test('time formatter respects 12/24-hour mode, AM/PM marker and midnight presentation', () => {
  const midnight = new Date('2024-09-06T00:05:00Z');
  assert.equal(formatTime(midnight, 'en-US', { ...DEFAULT_DISPLAY_FORMAT, midnightHour: 'zero' }), '0:05 AM');
  assert.equal(formatTime(midnight, 'en-US', { ...DEFAULT_DISPLAY_FORMAT, midnightHour: 'zero-padded' }), '00:05 AM');
  assert.equal(formatTime(midnight, 'en-US', { ...DEFAULT_DISPLAY_FORMAT, timeFormat: '24-hour', midnightHour: 'zero-padded', amPmMarker: 'invisible' }), '00:05');
  const afternoon = new Date('2024-09-06T13:05:00Z');
  assert.equal(formatTime(afternoon, 'en-US', { ...DEFAULT_DISPLAY_FORMAT, amPmMarker: 'only-am' }), '1:05');
  assert.equal(formatTime(afternoon, 'en-US', { ...DEFAULT_DISPLAY_FORMAT, amPmMarker: 'only-pm' }), '1:05 PM');
});

test('Chinese 12-hour output uses compact 上午/下午 markers for all hours and honors marker visibility choices', () => {
  const cases = [
    ['2024-09-06T01:05:00Z', '上午1:05'],
    ['2024-09-06T11:05:00Z', '上午11:05'],
    ['2024-09-06T12:05:00Z', '下午12:05'],
    ['2024-09-06T13:05:00Z', '下午1:05'],
    ['2024-09-06T19:05:00Z', '下午7:05'],
    ['2024-09-06T23:05:00Z', '下午11:05']
  ];
  for (const locale of ['zh-CN', 'zh-TW', 'zh-HK', 'zh-MO']) {
    for (const [value, expected] of cases) {
      assert.equal(formatTime(new Date(value), locale, DEFAULT_DISPLAY_FORMAT), expected, `${locale} ${value}`);
    }
  }
  const afternoon = new Date('2024-09-06T13:05:00Z');
  assert.equal(formatTime(afternoon, 'zh-HK', { ...DEFAULT_DISPLAY_FORMAT, amPmMarker: 'only-am' }), '1:05');
  assert.equal(formatTime(afternoon, 'zh-MO', { ...DEFAULT_DISPLAY_FORMAT, amPmMarker: 'only-pm' }), '下午1:05');
  assert.equal(formatTime(afternoon, 'zh-CN', { ...DEFAULT_DISPLAY_FORMAT, timeFormat: '24-hour' }), '13:05');
});

test('date-time formatter combines selected date and time format', () => {
  assert.equal(formatDateTime('2024-09-06T13:05:00Z', 'en-US', { ...DEFAULT_DISPLAY_FORMAT, dateOrder: 'YMD', dateSeparator: 'hyphen', timeFormat: '24-hour' }), '2024-9-6 13:05');
  assert.equal(formatDateTime('2024-09-06T13:05:00Z', 'zh-CN', { ...DEFAULT_DISPLAY_FORMAT, dateOrder: 'YMD', dateSeparator: 'hyphen' }), '2024-9-6 下午1:05');
});
