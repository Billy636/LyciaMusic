import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';

type ExitTask = () => Promise<void>;
const tasks = new Set<ExitTask>();
let listener: Promise<() => void> | undefined;
let quitting: Promise<void> | undefined;

export const quitApp = () => {
  quitting ??= Promise.allSettled([...tasks].map(async task => task()))
    .then(async results => {
      for (const result of results) {
        if (result.status === 'rejected') console.warn('Exit cleanup failed:', result.reason);
      }
      await invoke('exit_app');
    })
    .finally(() => { quitting = undefined; });
  return quitting;
};

// Tauri destroys the window when any onCloseRequested handler returns without
// preventing the close. Share one handler so all writes finish before exit.
export const onMainWindowExit = async (closeToTray: () => boolean, task: ExitTask) => {
  tasks.add(task);
  const main = getCurrentWindow();
  listener ??= main.onCloseRequested(async event => {
    event.preventDefault();
    if (closeToTray()) await main.hide();
    else await quitApp();
  });
  const unlisten = await listener;
  return () => {
    tasks.delete(task);
    if (!tasks.size) {
      unlisten();
      listener = undefined;
    }
  };
};
