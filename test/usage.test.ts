import { describe, expect, it } from 'vitest';

import { helpText } from '../src/cli/usage';

describe('helpText', () => {
  it('includes the main commands', () => {
    const text = helpText();
    expect(text).toContain('code-explorer index');
    expect(text).toContain('code-explorer status');
    expect(text).toContain('code-explorer export');
    expect(text).toContain('code-explorer group');
  });
});
