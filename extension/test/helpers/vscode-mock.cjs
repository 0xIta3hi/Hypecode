const Module = require('module');
const { EventEmitter } = require('events');

let requireApprovalSetting = true;
const loggedLines = [];

class MockEventEmitter {
  constructor() {
    this._emitter = new EventEmitter();
    this.event = (listener) => {
      this._emitter.on('fire', listener);
      return { dispose: () => this._emitter.removeListener('fire', listener) };
    };
  }
  fire(data) {
    this._emitter.emit('fire', data);
  }
  dispose() {
    this._emitter.removeAllListeners();
  }
}

const vscodeMock = {
  EventEmitter: MockEventEmitter,
  workspace: {
    workspaceFolders: [{ uri: { fsPath: process.cwd() } }],
    getConfiguration: () => ({
      get(key, defaultValue) {
        if (key === 'requireApproval') { return requireApprovalSetting; }
        return defaultValue;
      },
    }),
  },
  window: {
    createOutputChannel: () => ({
      appendLine(line) { loggedLines.push(line); },
      show() {},
      dispose() {},
    }),
    createTerminal: () => ({
      exitStatus: undefined,
      show() {},
      dispose() {},
    }),
    showInformationMessage: () => Promise.resolve(undefined),
    showWarningMessage: () => Promise.resolve(undefined),
    showErrorMessage: () => Promise.resolve(undefined),
  },
  __setRequireApproval(val) {
    requireApprovalSetting = val;
  },
  __getLoggedLines() {
    return loggedLines;
  },
  __clearLoggedLines() {
    loggedLines.length = 0;
  },
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') {
    return vscodeMock;
  }
  return originalLoad.call(this, request, parent, isMain);
};

module.exports = vscodeMock;
