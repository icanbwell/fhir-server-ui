import React, { useEffect, useState } from 'react';
import { useLocation, useParams } from 'react-router';
import { Box } from '@mui/material';
import SpreadsheetViewer from '../components/SpreadsheetViewer';
import Header from '../components/Header';
import Footer from '../components/Footer';
import { buildAuditEventDateParameters, getDefaultAuditEventRange } from '../utils/auditEventRange';

const ExcelViewerPage: React.FC = () => {
    const { resourceType, id, operation } = useParams<{
        resourceType: string;
        id?: string;
        operation?: string;
    }>();

    const { search } = useLocation();

    const [relativeUrl, setRelativeUrl] = useState<string>('');

    // Set page title when component mounts or params change
    useEffect(() => {
        // Construct relative URL
        if (resourceType) {
            document.title = id ? `${resourceType}/${id} Sheet` : (resourceType ?? 'Excel');
            let url = `/4_0_0/${resourceType}`;

            if (id) {
                url += `/${id}`;
            }

            if (operation) {
                url += `/${operation}`;
            }

            // include query parameters if present
            const queryString = new URLSearchParams(search);
            // The FHIR server requires a bounded date range for AuditEvent (else 400). The list
            // page injects a default 7-day window that never reaches the URL, so a spreadsheet
            // opened from it would otherwise carry no date at all.
            if (resourceType === 'AuditEvent' && !id && !queryString.has('date')) {
                buildAuditEventDateParameters(getDefaultAuditEventRange()).forEach((parameter) => {
                    const [name, value] = parameter.split('=');
                    queryString.append(name, value);
                });
            }
            if (queryString.toString()) {
                url += `?${queryString}`;
            }

            setRelativeUrl(url);
        }

        // Optional: Reset title when component unmounts
        return () => {
            document.title = 'FHIR Viewer';
        };
    }, [resourceType, id, operation, search]);

    return (
        <Box
            sx={{
                width: '100%',
                height: '100vh',
                display: 'flex',
                flexDirection: 'column',
                overflow: 'auto',
                margin: 0,
                padding: 0,
                boxSizing: 'border-box',
            }}
        >
            <Header />
            <Box
                sx={{
                    flex: 1,
                    width: '100%',
                    overflowX: 'auto',
                    overflowY: 'hidden',
                    position: 'relative',
                }}
            >
                {relativeUrl && (
                    <SpreadsheetViewer
                        relativeUrl={relativeUrl}
                        format="application/vnd.ms-excel"
                    />
                )}
            </Box>
            <Footer/>
        </Box>
    );
};

export default ExcelViewerPage;
