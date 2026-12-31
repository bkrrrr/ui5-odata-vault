import { After, Before } from "ui5-playwright-gherkin";
import { saveCounts, startCounting } from "../coverage/page.js";

Before(({ page }) => startCounting(page));
After(({ page }) => saveCounts(page));
