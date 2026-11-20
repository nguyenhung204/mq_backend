import { applyDecorators } from '@nestjs/common';
import { Matches } from 'class-validator';

// eslint-disable-next-line no-control-regex
const NO_NUL = /^[^\u0000]*$/;

/** Rejects a NUL byte in a text field (PostgreSQL refuses it with a 500; make it a 400 at the edge). */
export const NoNul = () => applyDecorators(Matches(NO_NUL, { message: '$property must not contain a NUL byte' }));
