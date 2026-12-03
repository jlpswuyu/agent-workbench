import React from 'react';
import { createRoot } from 'react-dom/client';
// 必须在 App 之前引入：它负责往 window.workbench 注册 HTTP 版 API
import './renderer-http-shim';
import { App } from './renderer/App';
import './renderer/styles.css';
import './renderer/app.css';

const root = document.getElementById('root');
if (!root) throw new Error('#root not found');

createRoot(root).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
