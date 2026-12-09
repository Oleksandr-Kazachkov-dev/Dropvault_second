-- Reverses 001_schema.sql: drops every table, children before parents.
DROP TABLE IF EXISTS app_settings;
DROP TABLE IF EXISTS sessions;
DROP TABLE IF EXISTS gifts;
DROP TABLE IF EXISTS receipts;
DROP TABLE IF EXISTS orders;
DROP TABLE IF EXISTS webhook_events;
DROP TABLE IF EXISTS payments;
DROP TABLE IF EXISTS units;
DROP TABLE IF EXISTS reservations;
DROP TABLE IF EXISTS offers;
DROP TABLE IF EXISTS games;
DROP TABLE IF EXISTS users;
