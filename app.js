/**
 * cPanel / Phusion Passenger entry (Application startup file: app.js).
 * Exports the Express app only — Passenger owns the HTTP server and PORT.
 * For local/production Node without Passenger, use: npm start (src/index.js).
 */
import app from './src/app.js'

export default app