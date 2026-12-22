import React from 'react';
import { createRoot } from 'react-dom/client';
import ChatApp from './ChatApp.jsx';
import OpsApp from './OpsApp.jsx';
import './styles.css';

const App = document.body.dataset.page === 'ops' ? OpsApp : ChatApp;

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
