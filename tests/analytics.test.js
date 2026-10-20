const { test } = require('node:test');
const assert = require('node:assert/strict');
test('comparison uses equal 7 day windows and handles no baseline', () => {
    const { compare } = require('../analytics');
    const days = Array.from({ length: 30 }, () => ({ recorded: true, stands: 2 }));
    assert.deepEqual(compare(days, 'stands'), { current: 14, previous: 14, change: 0 });
    days.slice(-14, -7).forEach(d => d.stands = 0);
    assert.equal(compare(days, 'stands').change, null);
    days.at(-1).recorded = false;
    assert.equal(compare(days, 'stands').incomplete, true);
});
