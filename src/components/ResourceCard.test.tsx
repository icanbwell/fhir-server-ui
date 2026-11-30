import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ResourceCard from './ResourceCard';
import { TResource } from '../types/resources/Resource';

const resource = (resourceType: string, id: string) =>
    ({ resourceType, id }) as unknown as TResource;

describe('ResourceCard upload document link', () => {
    it('links to the upload page for a Patient resource', () => {
        render(
            <MemoryRouter>
                <ResourceCard index={0} resource={resource('Patient', 'pat-1')} expanded={false} />
            </MemoryRouter>
        );

        expect(screen.getByRole('link', { name: /upload document/i })).toHaveAttribute(
            'href',
            '/document-upload/4_0_0/Patient/pat-1'
        );
    });

    it('does not show the upload link for a Person resource', () => {
        render(
            <MemoryRouter>
                <ResourceCard index={0} resource={resource('Person', 'per-1')} expanded={false} />
            </MemoryRouter>
        );

        expect(screen.queryByRole('link', { name: /upload document/i })).not.toBeInTheDocument();
    });

    it('does not show the upload link for other resource types', () => {
        render(
            <MemoryRouter>
                <ResourceCard index={0} resource={resource('Observation', 'obs-1')} expanded={false} />
            </MemoryRouter>
        );

        expect(screen.queryByRole('link', { name: /upload document/i })).not.toBeInTheDocument();
    });

    it('links to the upload page with the encounter subject reference for an Encounter resource', () => {
        render(
            <MemoryRouter>
                <ResourceCard
                    index={0}
                    resource={
                        { resourceType: 'Encounter', id: 'enc-1', subject: { reference: 'Patient/pat-1' } } as unknown as TResource
                    }
                    expanded={false}
                />
            </MemoryRouter>
        );

        expect(screen.getByRole('link', { name: /upload document/i })).toHaveAttribute(
            'href',
            '/document-upload/4_0_0/Encounter/enc-1?subjectReference=Patient%2Fpat-1'
        );
    });

    it('does not show the upload link for an Encounter without a subject', () => {
        render(
            <MemoryRouter>
                <ResourceCard index={0} resource={resource('Encounter', 'enc-2')} expanded={false} />
            </MemoryRouter>
        );

        expect(screen.queryByRole('link', { name: /upload document/i })).not.toBeInTheDocument();
    });
});

describe('ResourceCard compare converted link (dev only)', () => {
    afterEach(() => {
        vi.unstubAllEnvs();
    });

    const renderCard = (type: string) =>
        render(
            <MemoryRouter>
                <ResourceCard index={0} resource={resource(type, 'comp-1')} expanded={false} />
            </MemoryRouter>
        );

    it('links a Composition to the compare page on the dev server', () => {
        renderCard('Composition');

        expect(screen.getByRole('link', { name: /compare converted/i })).toHaveAttribute(
            'href',
            '/composition-compare/4_0_0/Composition/comp-1'
        );
    });

    it('does not link a Composition to the compare page outside the dev server', () => {
        vi.stubEnv('DEV', false);

        renderCard('Composition');

        expect(screen.queryByRole('link', { name: /compare converted/i })).not.toBeInTheDocument();
    });

    it('does not show the compare link for other resource types', () => {
        renderCard('Condition');

        expect(screen.queryByRole('link', { name: /compare converted/i })).not.toBeInTheDocument();
    });
});
