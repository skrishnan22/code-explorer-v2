import type { Foo } from './types';
import { b } from './b';
import { c } from './c';
import * as shared from '../shared';
import lodash from 'lodash';

export function a(): number {
  void (lodash as unknown);
  void (shared as unknown as Foo);
  return b() + c();
}
