import React from 'react';
import ReactDOM from 'react-dom/client';
import axios from 'axios';
import { localAddress } from './util/portConfig';
import { initializeUserOperationCache } from './util/userOperationCache';
import './index.css';

const root = ReactDOM.createRoot(document.getElementById('root'));

async function start() {
  root.render(<div role="status">正在加载 SHROOM-SEAT…</div>);
  try {
    const migration = window.__PORTS__?.preferenceMigration;
    if (migration) {
      await initializeUserOperationCache(window.localStorage, migration, async () => {
        const { data } = await axios.get(`${localAddress}/getFrameProcessingConfig`, { timeout: 5000 });
        if (data?.code !== 0 || typeof data.data?.locked !== 'boolean') {
          throw new Error('无法读取采集状态');
        }
        return data.data.locked;
      });
    }
    // App and the store read preferences at module initialization.
    const { default: App } = await import('./App');
    root.render(<App />);
  } catch (error) {
    console.error('[Startup] Initialization failed:', error);
    root.render(<div role="alert">应用初始化失败。 <button onClick={start}>重试 / Retry</button></div>);
  }
}

start();
