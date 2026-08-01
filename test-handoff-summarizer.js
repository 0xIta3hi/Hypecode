/**
 * Test Handoff Summarizer - Verify markdown generation
 */
const fs = require('fs');
const path = require('path');

const HandoffSummarizer = {
  generateHandoffSummary: (agentSession) => {
    let summary = `# Agent Handoff Summary\n\n`;
    summary += `**Session ID**: \`${agentSession.id}\`\n`;
    summary += `**From Agent**: ${agentSession.active_agent}\n`;
    summary += `**Duration**: ${new Date(agentSession.created_at).toISOString()}\n\n`;

    // Collect modified files
    const modifiedFiles = new Set();
    agentSession.events.forEach(event => {
      if (event.type === 'file_change') {
        modifiedFiles.add(event.payload.path);
      }
    });

    if (modifiedFiles.size > 0) {
      summary += `## Modified Files (${modifiedFiles.size})\n\n`;
      modifiedFiles.forEach(file => {
        summary += `- \`${file}\`\n`;
      });
      summary += '\n';
    }

    // Include diffs
    summary += `## Changes\n\n`;
    agentSession.events.forEach(event => {
      if (event.type === 'file_change') {
        summary += `### ${path.basename(event.payload.path)}\n\n`;
        summary += `\`\`\`diff\n${event.payload.diff}\n\`\`\`\n\n`;
      }
    });

    // Include command history
    const commands = agentSession.events.filter(e => e.type === 'command_run');
    if (commands.length > 0) {
      summary += `## Command History (${commands.length})\n\n`;
      commands.forEach((cmd, idx) => {
        summary += `${idx + 1}. \`${cmd.payload.command}\` (exit: ${cmd.payload.exit_code})\n`;
      });
      summary += '\n';
    }

    return summary;
  },

  getSummaryStats: (summary) => {
    const lines = summary.split('\n');
    const files = summary.match(/^- `/gm)?.length || 0;
    return {
      chars: summary.length,
      lines: lines.length,
      files,
    };
  },
};

// Load the actual session
try {
  const sessionPath = path.join(__dirname, '.hypecode', 'session.json');
  const session = JSON.parse(fs.readFileSync(sessionPath, 'utf8'));

  console.log('🧪 Testing Handoff Summarizer\n');
  console.log(`📁 Session ID: ${session.id}`);
  console.log(`📂 Project: ${session.project_root}\n`);

  const summary = HandoffSummarizer.generateHandoffSummary(session);
  const stats = HandoffSummarizer.getSummaryStats(summary);

  console.log('Generated Summary:');
  console.log('─'.repeat(60));
  console.log(summary);
  console.log('─'.repeat(60));
  console.log(`\n📊 Stats: ${stats.chars} chars, ${stats.lines} lines, ${stats.files} files`);
  console.log('✅ Handoff Summarizer test complete');
} catch (err) {
  console.error('❌ Error:', err.message);
  console.error('Make sure .hypecode/session.json exists');
}
