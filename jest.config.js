/** @type {import('jest').Config} */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/tests', '<rootDir>/src'],
  testMatch: ['**/*.spec.ts'],
  moduleFileExtensions: ['ts', 'js', 'json'],
  clearMocks: true,
  testTimeout: 30_000,
  setupFiles: ['<rootDir>/tests/jest.setup.ts'],
  collectCoverageFrom: ['src/modules/commission/domain/**/*.ts'],
};
