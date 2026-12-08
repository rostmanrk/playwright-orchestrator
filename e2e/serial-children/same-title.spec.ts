import { test } from '@playwright/test';

// A serial group whose children share a title, next to a test with that title
test.describe('flow', () => {
    test.describe.configure({ mode: 'serial' });
    test.describe('login', () => {
        test('step', async () => {});
    });
    test.describe('logout', () => {
        test('step', async () => {});
    });
});

test('step', async () => {});
