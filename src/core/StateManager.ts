import fs from 'fs';
import { randomUUID } from 'crypto';
import type { Logger } from '../types';
import { withLock } from '../utils/fileLock';

const LOCK_TIMEOUT_MS = 5000;

/**
 * Generic State Manager
 *
 * Handles loading, saving, and updating state files for bots.
 * Provides atomic writes and error recovery.
 *
 * Several instances may share one file: each save merges in the fields other instances changed
 * and this one did not. When both changed the same field, the later save wins.
 *
 * @template T - State type (must extend object)
 */
export class StateManager<T extends object> {
  private filePath: string;
  private state: T;
  private logger?: Logger;
  private defaultState: T;
  /** Fields as last read or written, to tell this instance's changes from another's. */
  private synced: Record<string, string | undefined>;

  /**
   * Create a new StateManager instance
   *
   * @param filePath - Path to the state file
   * @param defaultState - Default state if file doesn't exist
   * @param logger - Optional logger instance
   */
  constructor(filePath: string, defaultState: T, logger?: Logger) {
    this.filePath = filePath;
    this.defaultState = defaultState;
    this.logger = logger;
    this.state = { ...defaultState };
    this.synced = this.fingerprint();
  }

  private fingerprint(): Record<string, string | undefined> {
    return Object.fromEntries(Object.entries(this.state).map(([key, value]) => [key, JSON.stringify(value)]));
  }

  /** Take other instances' saved fields, except where this instance has unsaved changes. */
  private mergeFromDisk(): void {
    if (!fs.existsSync(this.filePath)) return;
    let disk: Record<string, unknown>;
    try {
      disk = JSON.parse(fs.readFileSync(this.filePath, 'utf-8'));
    } catch (error: any) {
      this.logger?.error(`Replacing unreadable state file: ${error.message}`);
      return;
    }
    const merged = { ...this.state } as Record<string, unknown>;
    for (const [key, value] of Object.entries(disk ?? {})) {
      if (JSON.stringify(merged[key]) === this.synced[key]) merged[key] = value;
    }
    this.state = merged as T;
  }

  /**
   * Load state from file
   * Returns default state if file doesn't exist or is invalid
   */
  async load(): Promise<T> {
    try {
      if (!fs.existsSync(this.filePath)) {
        this.logger?.info(`State file not found, using defaults: ${this.filePath}`);
        this.state = { ...this.defaultState };
        await this.save();
        return this.state;
      }

      const content = fs.readFileSync(this.filePath, 'utf-8');
      const parsed = JSON.parse(content);

      // Merge with defaults to handle missing fields in saved state
      this.state = { ...this.defaultState, ...parsed };
      this.synced = this.fingerprint();

      this.logger?.info(`State loaded from: ${this.filePath}`);
      return this.state;
    } catch (error: any) {
      this.logger?.error(`Failed to load state: ${error.message}`);
      this.state = { ...this.defaultState };
      return this.state;
    }
  }

  /**
   * Save current state to file
   * Uses atomic write (write to temp, then rename) under a lock shared with other instances
   */
  async save(): Promise<void> {
    this.write(true);
  }

  private write(merge: boolean): void {
    try {
      const written = withLock(`${this.filePath}.lock`, LOCK_TIMEOUT_MS, () => {
        if (merge) this.mergeFromDisk();
        const tempPath = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
        try {
          fs.writeFileSync(tempPath, JSON.stringify(this.state, null, 2), 'utf-8');
          fs.renameSync(tempPath, this.filePath);
        } catch (error) {
          fs.rmSync(tempPath, { force: true });
          throw error;
        }
        this.synced = this.fingerprint();
      });
      if (!written) throw new Error('another process is holding the state lock');

      this.logger?.debug?.(`State saved to: ${this.filePath}`);
    } catch (error: any) {
      this.logger?.error(`Failed to save state: ${error.message}`);
      throw error;
    }
  }

  /**
   * Get current state
   */
  getState(): T {
    return { ...this.state };
  }

  /**
   * Update state with partial changes
   * Automatically saves after update
   */
  async update(changes: Partial<T>): Promise<void> {
    this.state = { ...this.state, ...changes };
    await this.save();
  }

  /**
   * Set state completely
   * Automatically saves after set
   */
  async setState(newState: T): Promise<void> {
    this.state = { ...newState };
    this.write(false);
  }

  /**
   * Get a specific field from state
   */
  get<K extends keyof T>(key: K): T[K] {
    return this.state[key];
  }

  /**
   * Set a specific field in state
   * Automatically saves after set
   */
  async set<K extends keyof T>(key: K, value: T[K]): Promise<void> {
    this.state = { ...this.state, [key]: value };
    await this.save();
  }

  /**
   * Reset state to defaults
   * Automatically saves after reset
   */
  async reset(): Promise<void> {
    this.state = { ...this.defaultState };
    this.write(false);
    this.logger?.info('State reset to defaults');
  }

  /**
   * Check if state file exists
   */
  exists(): boolean {
    return fs.existsSync(this.filePath);
  }

  /**
   * Get file path
   */
  getFilePath(): string {
    return this.filePath;
  }

  /**
   * Create a backup of current state
   */
  async backup(suffix: string = 'backup'): Promise<string> {
    const backupPath = `${this.filePath}.${suffix}`;
    const content = JSON.stringify(this.state, null, 2);
    fs.writeFileSync(backupPath, content, 'utf-8');
    this.logger?.info(`State backup created: ${backupPath}`);
    return backupPath;
  }
}
