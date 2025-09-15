export async function fetchApi(endpoint: string, options?: RequestInit) {
  const response = await fetch(endpoint, {
    headers: {
      'Content-Type': 'application/json',
      ...options?.headers,
    },
    ...options,
  });

  if (!response.ok) {
    throw new Error(`API Error: ${response.status} ${response.statusText}`);
  }

  return response.json();
}

export const api = {
  // Sessions
  getSessions: () => fetchApi('/api/sessions'),
  getSession: (id: string) => fetchApi(`/api/sessions/${id}`),
  createSession: (data: any) => fetchApi('/api/sessions', {
    method: 'POST',
    body: JSON.stringify(data),
  }),
  updateSession: (id: string, data: any) => fetchApi(`/api/sessions/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(data),
  }),
  deleteSession: (id: string) => fetchApi(`/api/sessions/${id}`, {
    method: 'DELETE',
  }),

  // Questions
  getQuestions: (sessionId: string) => fetchApi(`/api/sessions/${sessionId}/questions`),
  askQuestion: (sessionId: string, question: string) => fetchApi(`/api/sessions/${sessionId}/questions`, {
    method: 'POST',
    body: JSON.stringify({ question }),
  }),

  // Stats
  getSessionStats: (sessionId: string) => fetchApi(`/api/sessions/${sessionId}/stats`),

  // Database management
  refreshDatabase: (sessionId: string) => fetchApi(`/api/sessions/${sessionId}/refresh`, {
    method: 'POST',
  }),
  clearDatabase: (sessionId: string) => fetchApi(`/api/sessions/${sessionId}/clear`, {
    method: 'DELETE',
  }),
};
