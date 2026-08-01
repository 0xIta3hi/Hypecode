#!/usr/bin/env node

/**
 * Quick test to verify ANSI cleaning and prompt formatting
 * 
 * Usage: node test-output-formatting.js
 */

// Simulate the stripAnsi function from chat.js
function stripAnsi(text) {
  if (!text) return '';
  
  let cleaned = text
    .replace(/\x1B\[[0-9;]*[A-Za-z]/g, '')
    .replace(/\x1B\][^\x07\x1B]*(?:\x07|\x1B\\)?/g, '')
    .replace(/\x1B/g, '')
    .replace(/.\x08/g, '')
    .replace(/\x08/g, '');

  // Convert box drawing characters
  cleaned = cleaned
    .replace(/─/g, '—')
    .replace(/│/g, '|')
    .replace(/┌/g, '+')
    .replace(/┐/g, '+')
    .replace(/└/g, '+')
    .replace(/┘/g, '+')
    .replace(/├/g, '+')
    .replace(/┤/g, '+')
    .replace(/┬/g, '+')
    .replace(/┴/g, '+')
    .replace(/┼/g, '+')
    .replace(/═/g, '=')
    .replace(/║/g, '|')
    .replace(/╔/g, '+')
    .replace(/╗/g, '+')
    .replace(/╚/g, '+')
    .replace(/╝/g, '+')
    .replace(/╠/g, '+')
    .replace(/╣/g, '+')
    .replace(/╦/g, '+')
    .replace(/╩/g, '+')
    .replace(/╬/g, '+')
    .replace(/》/g, '> ')
    .replace(/〉/g, '> ')
    .replace(/✓/g, '[✓]')
    .replace(/✗/g, '[✗]')
    .replace(/→/g, '->')
    .replace(/←/g, '<-')
    .replace(/↑/g, '^')
    .replace(/↓/g, 'v')
    .replace(/…/g, '...');

  return cleaned;
}

// Filter patterns
const FILTER_PATTERNS = [
  /^[│┌┐└┘├┤┬┴┼─═╔╗╚╝╠╣╦╩╬]+$/,
  // Only filter lines that are ONLY box drawing characters (not mixed content)
  /^[+=|—]+$/,  // Removed \s* to allow lines with content after |
  /GitHub Copilot v[\d.]+/,
  // Note: Don't filter standalone cost values here - they're handled in formatModelList
  // /^[0-9.]+x$/,  // REMOVED - handled in formatting
  /^[》>\s]*$/,
  /^[> ]+\s*$/,
  /^[\s│]+$/,
  /^[|\[\]]+$/,
];

function shouldFilterLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (trimmed.length < 3 && !/\w/.test(trimmed)) return true;
  
  for (const pattern of FILTER_PATTERNS) {
    if (pattern.test(trimmed)) return true;
  }
  
  return false;
}

// Simple prompt detection for testing
function detectPromptType(text) {
  if (/Do you trust|Are you sure|Confirm/i.test(text)) return 'confirmation';
  if (/models? \[model\]|Select.*model|Claude|GPT-|Sonnet/i.test(text)) return 'modelSelect';
  if (/^[》>].*$/m.test(text)) return 'arrowList';
  if (/^\s*\d+\.\s+/m.test(text)) return 'menuSelect';
  return null;
}

// Improved model list formatting - works on RAW text before box drawing conversion
function formatModelList(text) {
  const lines = text.split('\n');
  const formatted = [];
  const modelLines = [];
  let pendingModelName = null;
  let pendingSelected = false;
  
  for (const line of lines) {
    // Don't trim yet - we need to check for selection arrows at start
    const rawLine = line;
    const trimmed = line.trim();
    
    // Skip box drawing and noise (before conversion)
    if (/^[│┌┐└┘├┬┴┼─═╔╗╚╝╠╣╦╩╬+=]+$/.test(trimmed) || 
        /to navigate|Tab switch|Enter to select/i.test(trimmed) ||
        /^[|\[\]]+$/.test(trimmed)) {
      continue;
    }
    
    // Skip standalone cost values but merge with pending model
    if (/^[\d.]+x$/.test(trimmed)) {
      if (pendingModelName) {
        const prefix = pendingSelected ? '> ' : '  ';
        modelLines.push(`${prefix}${pendingModelName} ${trimmed}`.trim());
        pendingModelName = null;
        pendingSelected = false;
      }
      continue;
    }
    
    // Detect model entries (before box drawing conversion)
    const selectedModel = trimmed.match(/^[》>]\s*(.+?)(?:\s+(\d+\.?[\d]*x))?\s*$/);
    const plainModel = trimmed.match(/^([A-Za-z][A-Za-z0-9\s\.\-]+?)(?:\s+(\d+\.?[\d]*x))?\s*$/);
    
    if (selectedModel) {
      if (pendingModelName) {
        modelLines.push(`  ${pendingModelName}`);
      }
      
      const name = selectedModel[1].replace(/\s*✓.*$/, '').trim();
      const cost = selectedModel[2] || '';
      
      if (cost) {
        modelLines.push(`> ${name} ${cost}`);
      } else {
        pendingModelName = name;
        pendingSelected = true;
      }
    } else if (plainModel && !/^\d+\./.test(trimmed) && !/models? \[model\]/i.test(trimmed)) {
      if (pendingModelName) {
        modelLines.push(`  ${pendingModelName}`);
      }
      
      const name = plainModel[1].replace(/\s*✓.*$/, '').trim();
      const cost = plainModel[2] || '';
      
      if (cost) {
        modelLines.push(`  ${name} ${cost}`);
      } else {
        pendingModelName = name;
        pendingSelected = false;
      }
    } else if (/models? \[model\]|Select.*model/i.test(trimmed)) {
      if (pendingModelName) {
        modelLines.push(`  ${pendingModelName}`);
        pendingModelName = null;
      }
      formatted.push(trimmed);
    }
  }
  
  if (pendingModelName) {
    const prefix = pendingSelected ? '> ' : '  ';
    modelLines.push(`${prefix}${pendingModelName}`);
  }
  
  // Remove duplicates
  const seen = new Set();
  const uniqueModels = modelLines.filter(line => {
    const key = line.replace(/[> ]/g, '').replace(/\s+\d+\.?\d*x$/, '').trim();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  
  formatted.push(...uniqueModels);
  return formatted.join('\n');
}

function cleanCliOutput(text) {
  let cleaned = stripAnsi(text);
  
  // Detect prompt type and format BEFORE filtering
  const promptType = detectPromptType(text); // Use original text for detection
  if (promptType === 'modelSelect' || promptType === 'arrowList') {
    // Format on original text (before box drawing conversion)
    const formatted = formatModelList(text);
    // Then strip ANSI from formatted result
    cleaned = stripAnsi(formatted);
  }
  
  const lines = cleaned.split('\n');
  const cleanedLines = [];
  
  for (const line of lines) {
    const trimmed = line.trim();
    
    if (!shouldFilterLine(trimmed)) {
      cleanedLines.push(trimmed);
    }
  }
  
  return cleanedLines;
}

// Test cases - matching ACTUAL Copilot output format
console.log('=== Test 1: Model Selection Menu (Actual Format) ===\n');
const modelMenu = `
Select Model

Choose the AI model to use for Copilot CLI.

[Available] Upgrade

Search models...
> Claude Sonnet 4.5 (default) ✓     1x
  Claude Haiku 4.5                  0.33x
  Claude Opus 4.5                   3x
  Claude Sonnet 4                   1x
  GPT-5.3-Codex                     1x
  GPT-5.2-Codex                     1x
  GPT-5.2                           1x
  GPT-5.1-Codex-Max                 1x
`.trim();

console.log('INPUT:');
console.log(modelMenu);
console.log('\nOUTPUT:');
const cleanedModel = cleanCliOutput(modelMenu);
cleanedModel.forEach(line => console.log(line));

console.log('\n\n=== Test 2: Folder Trust Prompt ===\n');
const trustPrompt = `
┌────────────────────────────────────┐
│ Confirm folder trust               │
├────────────────────────────────────┤
│ Copilot may read files in this     │
│ folder. Reading untrusted files    │
│ may lead Copilot to behave in      │
│ unexpected ways.                   │
│                                    │
│ Do you trust the files?            │
│                                    │
│ 1. Yes                             │
│ 2. Yes, and remember               │
│ 3. No (Esc)                        │
└────────────────────────────────────┘
`.trim();

console.log('INPUT:');
console.log(trustPrompt);
console.log('\nOUTPUT:');
const cleanedTrust = cleanCliOutput(trustPrompt);
cleanedTrust.forEach(line => console.log(line));

console.log('\n\n=== Test 3: ANSI Colors + Box Drawings ===\n');
const ansiWithBox = '\x1b[36m┌──────────┐\x1b[0m\n\x1b[36m│\x1b[0m Hello \x1b[36m│\x1b[0m\n\x1b[36m└──────────\x1b[0m';
console.log('INPUT (with ANSI codes):');
console.log(ansiWithBox);
console.log('\nOUTPUT:');
const cleanedAnsi = cleanCliOutput(ansiWithBox);
cleanedAnsi.forEach(line => console.log(line));

console.log('\n\n=== All Tests Complete ===\n');
console.log('Expected results:');
console.log('✓ Box drawings converted to ASCII');
console.log('✓ ANSI codes removed');
console.log('✓ Noise filtered out');
console.log('✓ Model lists cleaned up');
console.log('✓ Prompts remain readable');
