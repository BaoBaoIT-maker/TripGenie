import {
  registerDecorator,
  ValidationArguments,
  ValidationOptions,
} from 'class-validator';
import {
  isPlainRecord,
  isSupportedLocale,
  SUPPORTED_LOCALES,
} from './locale.util';

export function isValidTranslationsPatch(
  value: unknown,
  maxLength: number,
): boolean {
  if (!isPlainRecord(value)) {
    return false;
  }

  for (const [key, entry] of Object.entries(value)) {
    if (!isSupportedLocale(key)) {
      return false;
    }
    if (entry === null) {
      continue;
    }
    if (typeof entry !== 'string' || entry.trim().length > maxLength) {
      return false;
    }
  }

  return true;
}

/**
 * Validates that a DTO field is a flat `{ [locale]: string | null }` map
 * restricted to `SUPPORTED_LOCALES` with trimmed length `<= maxLength`.
 */
export function IsTranslationsMap(
  maxLength: number,
  validationOptions?: ValidationOptions,
) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: 'isTranslationsMap',
      target: object.constructor,
      propertyName,
      constraints: [maxLength],
      options: validationOptions,
      validator: {
        validate(value: unknown, args: ValidationArguments) {
          const limit = args.constraints[0] as number;
          return isValidTranslationsPatch(value, limit);
        },
        defaultMessage(args: ValidationArguments) {
          const limit = args.constraints[0] as number;
          return `${args.property} must be a map of supported locales (${SUPPORTED_LOCALES.join(', ')}) with string values up to ${limit} characters or null.`;
        },
      },
    });
  };
}
