// Optional local conformance check; see identity-design.md for downloading data.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { fullFold } from './identity-unicode-data.mjs';

const dir = process.env.IDENTITY_UCD_DIR;
function readVerified(name, hash) {
    const bytes=readFileSync(join(dir,name));
    assert.equal(createHash('sha256').update(bytes).digest('hex'),hash,`${name} SHA-256`);
    return bytes.toString('utf8');
}
const sequence = value => String.fromCodePoint(...value.trim().split(/\s+/).map(x=>parseInt(x,16)));

test('optional official Unicode 15.1 full NFKC and casefold vectors (host runtime only)', {skip: !dir}, () => {
    const tests=readVerified('NormalizationTest.txt','871238e37e3be0696ec2bd0891119a041b052da1a84485eda05a5438724b223e');
    let count=0;
    for (const line of tests.split('\n')) {
        const value=line.split('#')[0].trim();
        if (!value || value.startsWith('@')) continue;
        const fields=value.split(';').slice(0,5).map(sequence);
        for (const column of fields) assert.equal(column.normalize('NFKC'),fields[3], `normalization vector ${count}`);
        count++;
    }
    assert.equal(count,19074);
    const cases=readVerified('CaseFolding.txt','4e55acfdc32825a22e87670e9056a3bf94ad7c5400065778e9e10f8314372bcf');
    const expected=new Map();
    for (const line of cases.split('\n')) {
        const value=line.split('#')[0].trim();
        if (!value) continue;
        const [cp,status,mapping]=value.split(';').map(x=>x.trim());
        if (status==='C' || status==='F') expected.set(parseInt(cp,16),sequence(mapping));
    }
    assert.deepEqual(fullFold,expected);
    assert.equal(fullFold.size,1530);
});
