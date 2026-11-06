import { Component, inject } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { IdleWatch } from './core/idle';

@Component({
  imports: [RouterOutlet],
  selector: 'app-root',
  template: '<router-outlet />',
})
export class App {
  constructor() {
    inject(IdleWatch).start();
  }
}
