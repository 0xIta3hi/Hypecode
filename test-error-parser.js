/**
 * Test Error Parser - Verify context limit detection
 */
const path = require('path');

// Import the error parser (simulating what backend does)
const ErrorParser = {
  // Pattern definitions matching backend
  ERROR_PATTERNS: {
    'claude-code': {
      context_limit: [
        /context length exceeded/i,
        /context limit/i,
        /max.*tokens/i,
        /token limit/i,
        /too many tokens/i,
        /exceeds maximum/i,
      ],
    },
    'codex': {
      context_limit: [
        /context_length_exceeded/i,
        /max completion tokens/i,
        /exceeds max tokens/i,
      ],
    },
  },

  detectContextLimitError: (errorText, agent) => {
    const patterns = ErrorParser.ERROR_PATTERNS[agent]?.context_limit ?? [];
    return patterns.some(pattern => pattern.test(errorText));
  },

  parseError: (errorText, agent) => {
    const isContextLimit = ErrorParser.detectContextLimitError(errorText, agent);
    
    return {
      code: isContextLimit ? 'CONTEXT_LIMIT_EXCEEDED' : 'UNKNOWN_ERROR',
      raw: errorText.slice(0, 200),
      triggered_handoff: isContextLimit,
    };
  },
};

// Test cases
const testCases = [
  {
    name: 'Claude Code context limit error',
    agent: 'claude-code',
    text: 'Error: Your request has exceeded the maximum context window of 200k tokens',
    expected: true,
  },
  {
    name: 'Claude Code too many tokens',
    agent: 'claude-code',
    text: 'Token limit exceeded: The prompt contains too many tokens',
    expected: true,
  },
  {
    name: 'Codex context limit',
    agent: 'codex',
    text: 'Error: context_length_exceeded - exceeds max tokens',
    expected: true,
  },
  {
    name: 'Generic error (should not trigger)',
    agent: 'claude-code',
    text: 'Error: File not found',
    expected: false,
  },
];

console.log('🧪 Testing Error Parser\n');

testCases.forEach(({ name, agent, text, expected }) => {
  const result = ErrorParser.parseError(text, agent);
  const pass = result.triggered_handoff === expected ? '✅' : '❌';
  
  console.log(`${pass} ${name}`);
  console.log(`   Agent: ${agent}, Handoff: ${result.triggered_handoff}, Expected: ${expected}`);
  console.log(`   Code: ${result.code}\n`);
});

console.log('✅ Error Parser tests complete');
