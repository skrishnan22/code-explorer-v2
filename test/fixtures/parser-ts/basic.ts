import React, { useState as useSt } from 'react';
import type { Foo } from './types';
import { bar } from '../bar';
import * as utils from './utils';
import './side-effects';

/**
 * Adds two numbers.
 */
export function add(a: number, b: number): number {
  return a + b;
}

const mul = (a: number, b: number): number => {
  return a * b;
};

/** Greeter class. */
export class Greeter extends BaseGreeter implements IGreet {
  public greet(name: string): string {
    return `hi ${name}`;
  }

  private secret(): void {}

  protected async ping(): Promise<void> {
    return;
  }
}
