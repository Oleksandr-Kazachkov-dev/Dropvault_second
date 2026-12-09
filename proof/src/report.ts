import { basename } from 'node:path';
import type { Reporter, SerializedError, TestModule } from 'vitest/node';
import type { ProofMeta } from './client.js';

const numbers = (stock: ProofMeta['stock']): string => (stock ? `stock=${stock.stock} sold=${stock.sold} reserved=${stock.reserved} available=${stock.available}` : 'stock=n/a');

/** One line per proof: `PASS|FAIL  proof N  <stock numbers>  <what it shows>`, then a one-line verdict. */
export default class ProofReporter implements Reporter {
  onTestRunEnd(testModules: ReadonlyArray<TestModule>, unhandledErrors: ReadonlyArray<SerializedError>): void {
    const lines: string[] = [];
    let failed = unhandledErrors.length;
    for (const module of [...testModules].sort((a, b) => a.moduleId.localeCompare(b.moduleId))) {
      const tests = [...module.children.allTests()];
      const results = tests.map((test) => test.result());
      const ok = tests.length > 0 && results.every((result) => result.state === 'passed');
      if (!ok) failed += 1;
      const number = /^(\d+)-/.exec(basename(module.moduleId))?.[1] ?? '?';
      const metas = tests.map((test) => (test.meta() as { proof?: ProofMeta }).proof);
      const detail = metas.map((meta) => (metas.length > 1 ? `[${meta?.label ?? '?'}] ` : '') + numbers(meta?.stock)).join('  ');
      lines.push(`${ok ? 'PASS' : 'FAIL'}  proof ${number}  ${detail}  ${metas[0]?.title ?? ''}`.trimEnd());
      for (const result of results) {
        if (result.state !== 'failed') continue;
        const message = result.errors?.[0]?.message ?? 'failed';
        lines.push(`      ${message.split('\n').slice(0, 3).join('\n      ')}`);
      }
      if (tests.length === 0) lines.push('      no tests ran for this proof');
    }
    for (const error of unhandledErrors) lines.push(`ERROR  ${error.message}`);
    console.log(`\n${lines.join('\n')}\n\n${failed === 0 ? 'ALL PROOFS PASSED' : `${failed} PROOF(S) FAILED`}`);
  }
}
