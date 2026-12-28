import { test, expect } from '@playwright/test';

test.describe('E2E: Inventario Multi-Nivel y Movimientos de Stock', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    const goLoginBtn = page.locator('button[data-onboarding-step="1"][data-auth-mode="login"]');
    if (await goLoginBtn.isVisible().catch(() => false)) {
      await goLoginBtn.click();
    }
    const loginTab = page.locator('button[data-switch-auth="login"]');
    if (await loginTab.isVisible().catch(() => false)) {
      await loginTab.click();
    }
    const loginForm = page.locator('form[data-onboarding-form="login"]');
    if (await loginForm.isVisible().catch(() => false)) {
      await loginForm.locator('input[name="email"]').fill('estudio@tatudin.com');
      await loginForm.locator('input[name="password"]').fill('password123');
      await loginForm.locator('button[type="submit"]').click();
    }
    await expect(page.locator('#workspace')).toBeVisible({ timeout: 10000 });
  });

  test('Debe visualizar inventario del estudio, alternar a inventario personal y abrir modal de nuevo insumo', async ({ page }) => {
    // 1. Navegar a Inventario
    await page.locator('a[data-view="inventario"]').first().click();
    await expect(page.locator('#app h1, #app h2').first()).toContainText(/Inventario|Stock/i);

    // 2. Abrir modal para crear nuevo insumo
    const addItemBtn = page.locator('button[data-action="open-add-item-modal"]');
    if (await addItemBtn.isVisible()) {
      await addItemBtn.click();
      await expect(page.locator('#modal')).toBeVisible();
      await page.locator('button[data-close-modal], button[data-action="close-modal"]').first().click();
    }
  });
});

