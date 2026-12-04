import { describe, expect, it } from 'vitest';
import { chargeLocationSchema, chargeName, needsDoctor, sameHospital } from '../src/receipts.js';

const alone = { location: 'Makati', hospital: 'General Hospital', doctor: '' };
const santos = { location: 'makati', hospital: 'general hospital', doctor: 'Dr. Santos' };

describe('where to charge', () => {
  it('names a choice by what it has', () => {
    expect(chargeName({ location: 'Makati', hospital: 'General Hospital', doctor: 'Dr. Santos' })).toBe('Makati / General Hospital / Dr. Santos');
    expect(chargeName({ location: '', hospital: 'Solara Pharma Corp.', doctor: '' })).toBe('Solara Pharma Corp.');
  });

  it('asks for the doctor only where the hospital has doctors', () => {
    expect(sameHospital(alone, santos)).toBe(true);
    expect(needsDoctor(alone, [alone, santos])).toBe(true);
    expect(needsDoctor(santos, [alone, santos])).toBe(false);
    expect(needsDoctor(alone, [alone])).toBe(false);
    // The same hospital name somewhere else is another hospital.
    expect(needsDoctor(alone, [alone, { ...santos, location: 'Taguig' }])).toBe(false);
  });

  it('tidies what is typed and insists on a hospital or company', () => {
    expect(chargeLocationSchema.parse({ location: ' Makati ', hospital: 'General   Hospital' })).toEqual({ location: 'Makati', hospital: 'General Hospital' });
    expect(chargeLocationSchema.safeParse({ location: 'Makati', doctor: 'Dr. Santos' }).success).toBe(false);
    expect(chargeLocationSchema.safeParse({ hospital: 'A' }).success).toBe(false);
    // Changing one part must not blank the others.
    expect(chargeLocationSchema.partial().parse({ isActive: false })).toEqual({ isActive: false });
  });
});
