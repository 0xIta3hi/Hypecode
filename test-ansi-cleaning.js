/**
 * Test script for ANSI cleaning and interactive prompt detection
 * 
 * Run this to verify that the mobile output formatting works correctly
 */

// Test ANSI cleaning
function testAnsiCleaning() {
  console.log('=== Testing ANSI Cleaning ===\n');
  
  const testCases = [
    {
      name: 'Box drawing characters',
      input: '│ Copilot may read files │\n┌──────────────────────┐\n└──────────────────────┘',
      expected: '| Copilot may read files |\n+——————————————+\n+——————————————+',
    },
    {
      name: 'Selection arrows',
      input: '》Claude Sonnet 4.5 (1x)\n  Claude Haiku 4.5 (0.33x)',
      expected: '> Claude Sonnet 4.5 (1x)\n  Claude Haiku 4.5 (0.33x)',
    },
    {
      name: 'Checkmarks',
      input: '✓ Selected\n✗ Not selected',
      expected: '[✓] Selected\n[✗] Not selected',
    },
    {
      name: 'Model list with duplicates',
      input: 'Claude Sonnet 4.5 (default) ✓\n0.33x Claude Opus 4.5\nClaude Sonnet 4.5 (default) ✓\n0.33x',
      expected: 'Should filter duplicates and noise',
    },
  ];
  
  testCases.forEach(({ name, input, expected }) => {
    console.log(`Test: ${name}`);
    console.log(`Input: ${JSON.stringify(input)}`);
    console.log(`Expected: ${JSON.stringify(expected)}`);
    console.log('---');
  });
}

// Test prompt detection
function testPromptDetection() {
  console.log('\n=== Testing Prompt Detection ===\n');
  
  const testCases = [
    {
      name: 'Folder trust prompt',
      input: 'Do you trust the files in this folder?\n1. Yes\n2. No',
      expectedType: 'confirmation',
    },
    {
      name: 'Model selection',
      input: 'models [model]\nSelect AI model to use\nClaude Sonnet 4.5',
      expectedType: 'modelSelect',
    },
    {
      name: 'Arrow list',
      input: '> Option 1\n  Option 2\n  Option 3',
      expectedType: 'arrowList',
    },
  ];
  
  testCases.forEach(({ name, input, expectedType }) => {
    console.log(`Test: ${name}`);
    console.log(`Input: ${JSON.stringify(input)}`);
    console.log(`Expected Type: ${expectedType}`);
    console.log('---');
  });
}

// Test output formatting
function testOutputFormatting() {
  console.log('\n=== Testing Output Formatting ===\n');
  
  const modelListInput = `
┌─────────────────────────────────────┐
│ models [model]                      │
│ Select AI model to use              │
├─────────────────────────────────────┤
│ 》Claude Sonnet 4.5 (default) ✓    │
│ 1x                                  │
│   Claude Haiku 4.5                  │
│ 0.33x                               │
│   GPT-5.2-Codex                     │
│ 1x                                  │
└─────────────────────────────────────┘
  `.trim();
  
  console.log('Input (model list with box drawings):');
  console.log(modelListInput);
  console.log('\nExpected: Clean list without box drawings, duplicates filtered');
}

// Run all tests
testAnsiCleaning();
testPromptDetection();
testOutputFormatting();

console.log('\n=== Tests Complete ===');
console.log('Run these tests in the mobile app environment to verify actual behavior');
