import { AppController } from './ui/appController.ts';
import { initProgressiveEnhancements } from './utils/polyfills.ts';

initProgressiveEnhancements();

const app = new AppController();
app.mount();
