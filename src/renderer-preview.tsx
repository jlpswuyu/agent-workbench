import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './renderer/App';
import './renderer/styles.css';
import './renderer/app.css';

const root = document.getElementById('root');
if (!root) throw new Error('#root not found');

createRoot(root).render(<App />);
