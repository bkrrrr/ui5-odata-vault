import { After, Before } from "ui5-playwright-gherkin";
import { saveCounts, startCounting } from "ui5-playwright-gherkin/coverage";

Before(({ page }) => startCounting(page));
After(({ page }) => saveCounts(page));
