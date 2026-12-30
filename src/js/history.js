/**
 * Generic UNDO/REDO stack built from executable commands:
 *
 *   { label: string, redo: () => void, undo: () => void }
 *
 * The history manager only stores and invokes commands. It has no canvas,
 * layer, or DOM dependencies, so it can be reused for other editors.
 */

export class HistoryManager {
  /**
   * @param {number} [limit] Maximum number of undoable commands.
   */
  constructor(limit = 60) {
    const safeLimit = Number.isFinite(Number(limit)) && Number(limit) > 0
      ? Math.floor(Number(limit))
      : 60;

    this.limit = safeLimit;
    /** @type {{label: string, redo: Function, undo: Function}[]} */
    this._undoStack = [];
    /** @type {{label: string, redo: Function, undo: Function}[]} */
    this._redoStack = [];
  }

  /**
   * Run a command and add it to the undo stack. Executing a new command clears
   * the redo stack, as usual for linear undo history.
   * @param {{label?: string, redo: Function, undo: Function}} command
   * @returns {{label: string, redo: Function, undo: Function}}
   */
  execute(command) {
    if (!command || typeof command.redo !== 'function' || typeof command.undo !== 'function') {
      throw new TypeError('History commands need callable redo() and undo() functions.');
    }

    const normalized = {
      label: typeof command.label === 'string' ? command.label : '操作',
      redo: command.redo,
      undo: command.undo,
    };

    normalized.redo();
    this._undoStack.push(normalized);
    this._redoStack.length = 0;

    if (this._undoStack.length > this.limit) {
      this._undoStack.splice(0, this._undoStack.length - this.limit);
    }

    return normalized;
  }

  /**
   * Undo the latest command.
   * @returns {{label: string, redo: Function, undo: Function} | null}
   */
  undo() {
    const command = this._undoStack.pop();
    if (!command) return null;

    try {
      command.undo();
    } catch (error) {
      this._undoStack.push(command);
      throw error;
    }

    this._redoStack.push(command);
    return command;
  }

  /**
   * Redo the most recently undone command.
   * @returns {{label: string, redo: Function, undo: Function} | null}
   */
  redo() {
    const command = this._redoStack.pop();
    if (!command) return null;

    try {
      command.redo();
    } catch (error) {
      this._redoStack.push(command);
      throw error;
    }

    this._undoStack.push(command);
    return command;
  }

  canUndo() {
    return this._undoStack.length > 0;
  }

  canRedo() {
    return this._redoStack.length > 0;
  }

  get undoCount() {
    return this._undoStack.length;
  }

  get redoCount() {
    return this._redoStack.length;
  }

  /** Label of the command that undo() would run. */
  get undoLabel() {
    return this._undoStack[this._undoStack.length - 1]?.label ?? null;
  }

  /** Label of the command that redo() would run. */
  get redoLabel() {
    return this._redoStack[this._redoStack.length - 1]?.label ?? null;
  }

  /**
   * Replace the undo/redo stacks with already-built commands, without executing
   * them. Used when restoring a persisted edit history.
   * @param {Array<{label?: string, redo: Function, undo: Function}>} undoCommands
   * @param {Array<{label?: string, redo: Function, undo: Function}>} [redoCommands]
   */
  restoreStacks(undoCommands = [], redoCommands = []) {
    const normalize = (list) => {
      if (!Array.isArray(list)) throw new TypeError('History stacks must be arrays.');
      return list.map((command) => {
        if (!command || typeof command.redo !== 'function' || typeof command.undo !== 'function') {
          throw new TypeError('History commands need callable redo() and undo() functions.');
        }
        return {
          label: typeof command.label === 'string' ? command.label : '操作',
          redo: command.redo,
          undo: command.undo,
        };
      });
    };

    this._undoStack = normalize(undoCommands);
    this._redoStack = normalize(redoCommands);
  }

  clear() {
    this._undoStack = [];
    this._redoStack = [];
  }
}
