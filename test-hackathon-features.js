/**
 * HypeCode Hackathon Features — Verification Script
 * 
 * This script provides scenarios to manually test the new Self-Healing
 * and Snapshot/Rollback features using the VS Code Extension.
 */

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

console.log('🚀 HypeCode Hackathon Feature Tester');
console.log('------------------------------------');

/**
 * Scenario 1: Self-Healing Terminal
 * We run a command we know will fail with a "command not found" error.
 */
function testSelfHealing() {
    console.log('\n[1] Testing Self-Healing...');
    console.log('Instruction: Run a non-existent command in VS Code AI Bridge terminal.');
    console.log('Example: "nonexistent-command-xyz"');
    console.log('Expected: Extension should capture stderr and send "command:suggest_fix" to bridge.');
}

/**
 * Scenario 2: Snapshot & Rollback
 * We create a dummy file, run a high-risk command, and then rollback.
 */
function testSnapshotRollback() {
    console.log('\n[2] Testing Snapshot & Rollback...');
    
    // 1. Ensure we are in a git repo
    try {
        execSync('git rev-parse --is-inside-work-tree');
    } catch (e) {
        console.error('❌ Error: This test must be run inside a Git repository.');
        return;
    }

    const testFile = path.join(process.cwd(), 'HACKATHON_TEST.txt');
    
    console.log('Steps:');
    console.log(`1. Create a dummy file: echo "original" > ${testFile}`);
    fs.writeFileSync(testFile, 'original state');
    
    console.log('2. In VS Code, run a HIGH RISK command (e.g., "rm HACKATHON_TEST.txt").');
    console.log('   (The CommandManager detects "rm " as high risk).');
    
    console.log('3. Verify in VS Code Output (AI Command Bridge) that a Snapshot was taken.');
    console.log('4. Send a rollback request from your Mobile app (or mock signal).');
    console.log(`5. Verify ${testFile} is RESTORED to "original state".`);
}

testSelfHealing();
testSnapshotRollback();

console.log('\n------------------------------------');
console.log('Note: To see the events in real-time, keep the Backend logs open:');
console.log('cd backend && npm run dev');
