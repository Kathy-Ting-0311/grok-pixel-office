import type { Bot } from './types';

export type EmployeeDetails = Partial<
  Pick<Bot, 'name' | 'role' | 'team' | 'specialty' | 'personalityText'>
>;
export type EmployeeDirectory = Record<string, EmployeeDetails>;
