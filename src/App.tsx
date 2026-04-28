import { useState, useRef, useEffect, useCallback } from 'react'
import Editor from '@monaco-editor/react'
import { invoke } from '@tauri-apps/api/tauri'

interface RequestHistory {
  id: number
  method: string
  url: string
  headers: string
  body: string
  response: string
  timestamp: string
}

interface Environment {
  id: number
  name: string
  variables: string
}

interface JsonNodeProps {
  key: string
  value: unknown
  depth: number
  isLast: boolean
}

const JsonNode = ({ key, value, depth, isLast }: JsonNodeProps) => {
  const [expanded, setExpanded] = useState(depth < 2)

  if (typeof value === 'object' && value !== null) {
    const isArray = Array.isArray(value)
    const entries = isArray ? value.map((v, i) => [i, v] as [number, unknown]) : Object.entries(value as object)
    const hasEntries = entries.length > 0

    return (
      <div style={{ paddingLeft: depth > 0 ? 16 : 0 }}>
        <div
          className="flex items-center cursor-pointer hover:bg-gray-700 rounded"
          onClick={() => setExpanded(!expanded)}
        >
          <span className="text-gray-400 mr-1">{expanded ? '▼' : '▶'}</span>
          <span className="text-blue-400">{key}</span>
          <span className="text-gray-500 ml-1">
            {isArray ? `[${entries.length}]` : `{${entries.length}}`}
          </span>
        </div>
        {expanded && hasEntries && (
          <div>
            {entries.map(([k, v], i) => (
              <JsonNode
                key={k as string}
                key={String(k)}
                value={v}
                depth={depth + 1}
                isLast={i === entries.length - 1}
              />
            ))}
          </div>
        )}
        {expanded && !hasEntries && (
          <div style={{ paddingLeft: 16 }} className="text-gray-500">
            {isArray ? '[]' : '{}'}
          </div>
        )}
      </div>
    )
  }

  const getValueColor = (v: unknown) => {
    if (typeof v === 'string') return 'text-green-400'
    if (typeof v === 'number') return 'text-orange-400'
    if (typeof v === 'boolean') return 'text-purple-400'
    if (v === null) return 'text-gray-500'
    return 'text-gray-300'
  }

  return (
    <div style={{ paddingLeft: depth > 0 ? 16 : 0 }} className="flex items-center">
      <span className="text-blue-400 mr-2">{key}:</span>
      <span className={getValueColor(value)}>
        {typeof value === 'string' ? `"${value}"` : String(value)}
      </span>
      {isLast && <span className="text-gray-500"></span>}
    </div>
  )
}

const EmptyState = ({ icon, title, description }: { icon: string; title: string; description: string }) => (
  <div className="flex flex-col items-center justify-center h-full text-gray-400">
    <div className="text-6xl mb-4">{icon}</div>
    <div className="text-xl font-semibold mb-2">{title}</div>
    <div className="text-sm">{description}</div>
  </div>
)

function App() {
  const [activeTab, setActiveTab] = useState<'rest' | 'graphql' | 'websocket'>('rest')
  const [method, setMethod] = useState('GET')
  const [url, setUrl] = useState('')
  const [headers, setHeaders] = useState('{\n  "Content-Type": "application/json"\n}')
  const [body, setBody] = useState('')
  const [graphqlQuery, setGraphqlQuery] = useState('{\n  "query": "query { users { id name } }"\n}')
  const [graphqlVariables, setGraphqlVariables] = useState('{}')
  const [websocketUrl, setWebsocketUrl] = useState('')
  const [websocketMessage, setWebsocketMessage] = useState('')
  const [response, setResponse] = useState('')
  const [responseStatus, setResponseStatus] = useState<number | null>(null)
  const [responseTime, setResponseTime] = useState<number | null>(null)
  const [loading, setLoading] = useState(false)
  const [websocketConnected, setWebsocketConnected] = useState(false)
  const [history, setHistory] = useState<RequestHistory[]>([])
  const [showHistory, setShowHistory] = useState(false)
  const [environments, setEnvironments] = useState<Environment[]>([])
  const [activeEnvId, setActiveEnvId] = useState<number | null>(null)
  const [environmentVariables, setEnvironmentVariables] = useState('{\n  "baseUrl": "https://api.example.com"\n}')
  const [showEnvironment, setShowEnvironment] = useState(false)
  const [responseView, setResponseView] = useState<'json' | 'tree' | 'raw'>('json')
  const [activeEditorTab, setActiveEditorTab] = useState<'headers' | 'body' | 'params'>('headers')
  const wsRef = useRef<WebSocket | null>(null)
  const [webSocketMessages, setWebSocketMessages] = useState<{ type: 'sent' | 'received'; message: string; time: string }[]>([])

  const loadHistory = useCallback(async () => {
    try {
      const historyData = await invoke<RequestHistory[]>('get_request_history')
      setHistory(historyData)
    } catch (error) {
      console.error('Error loading history:', error)
    }
  }, [])

  const loadEnvironments = useCallback(async () => {
    try {
      const envData = await invoke<Environment[]>('get_environments')
      setEnvironments(envData)
    } catch (error) {
      console.error('Error loading environments:', error)
    }
  }, [])

  const saveEnvironment = async () => {
    try {
      const envName = `env_${Date.now()}`
      await invoke('save_environment', {
        name: envName,
        variables: environmentVariables
      })
      await loadEnvironments()
    } catch (error) {
      console.error('Error saving environment:', error)
    }
  }

  const deleteEnvironment = async (id: number) => {
    try {
      await invoke('delete_environment', { id })
      await loadEnvironments()
      if (activeEnvId === id) {
        setActiveEnvId(null)
        setEnvironmentVariables('{\n  "baseUrl": "https://api.example.com"\n}')
      }
    } catch (error) {
      console.error('Error deleting environment:', error)
    }
  }

  const selectEnvironment = (env: Environment) => {
    setActiveEnvId(env.id)
    setEnvironmentVariables(env.variables)
    setShowEnvironment(false)
  }

  const replaceVariables = (str: string): string => {
    try {
      const variables = JSON.parse(environmentVariables)
      return str.replace(/\{\{([^}]+)\}\}/g, (match, key) => {
        return variables[key.trim()] || match
      })
    } catch {
      return str
    }
  }

  const sendRestRequest = async () => {
    if (!url.trim()) {
      setResponse('Error: URL is required')
      return
    }

    setLoading(true)
    setResponse('')
    setResponseStatus(null)
    setResponseTime(null)

    const startTime = Date.now()

    try {
      let parsedHeaders: Record<string, string> = {}
      try {
        parsedHeaders = JSON.parse(replaceVariables(headers))
      } catch {
        setResponse('Error: Invalid headers JSON')
        setLoading(false)
        return
      }

      const config: RequestInit = {
        method,
        headers: parsedHeaders,
      }

      if (method !== 'GET' && method !== 'DELETE' && body.trim()) {
        config.body = replaceVariables(body)
      }

      const res = await fetch(replaceVariables(url), config)
      const elapsed = Date.now() - startTime

      const contentType = res.headers.get('content-type') || ''
      let data: unknown
      let responseText: string

      if (contentType.includes('application/json')) {
        data = await res.json()
        responseText = JSON.stringify(data, null, 2)
      } else {
        responseText = await res.text()
      }

      setResponse(responseText)
      setResponseStatus(res.status)
      setResponseTime(elapsed)

      try {
        await invoke('save_request_history', {
          method,
          url,
          headers,
          body,
          response: responseText
        })
        await loadHistory()
      } catch (e) {
        console.error('Error saving history:', e)
      }
    } catch (error) {
      setResponse(`Error: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setLoading(false)
    }
  }

  const sendGraphqlRequest = async () => {
    if (!url.trim()) {
      setResponse('Error: GraphQL endpoint URL is required')
      return
    }

    setLoading(true)
    setResponse('')
    setResponseStatus(null)
    setResponseTime(null)

    const startTime = Date.now()

    try {
      let parsedHeaders: Record<string, string> = {}
      try {
        parsedHeaders = JSON.parse(replaceVariables(headers))
      } catch {
        parsedHeaders = { 'Content-Type': 'application/json' }
      }

      const graphqlBody: Record<string, unknown> = {}
      try {
        const queryObj = JSON.parse(graphqlQuery)
        graphqlBody.query = queryObj.query || graphqlQuery
        if (queryObj.variables) graphqlBody.variables = queryObj.variables
      } catch {
        graphqlBody.query = graphqlQuery
      }

      const variablesObj = JSON.parse(replaceVariables(graphqlVariables))
      if (Object.keys(variablesObj).length > 0) {
        graphqlBody.variables = variablesObj
      }

      const res = await fetch(replaceVariables(url), {
        method: 'POST',
        headers: parsedHeaders,
        body: JSON.stringify(graphqlBody),
      })

      const elapsed = Date.now() - startTime
      const data = await res.json()
      const responseText = JSON.stringify(data, null, 2)

      setResponse(responseText)
      setResponseStatus(res.status)
      setResponseTime(elapsed)

      try {
        await invoke('save_request_history', {
          method: 'POST',
          url,
          headers: JSON.stringify(parsedHeaders),
          body: JSON.stringify(graphqlBody),
          response: responseText
        })
        await loadHistory()
      } catch (e) {
        console.error('Error saving history:', e)
      }
    } catch (error) {
      setResponse(`Error: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setLoading(false)
    }
  }

  const connectWebSocket = () => {
    if (!websocketUrl.trim()) {
      setResponse('Error: WebSocket URL is required')
      return
    }

    try {
      wsRef.current = new WebSocket(replaceVariables(websocketUrl))
      setWebSocketMessages([])

      wsRef.current.onopen = () => {
        setWebsocketConnected(true)
        setResponse(`[${new Date().toLocaleTimeString()}] Connected to ${replaceVariables(websocketUrl)}`)
      }

      wsRef.current.onmessage = (event) => {
        const msg = {
          type: 'received' as const,
          message: event.data,
          time: new Date().toLocaleTimeString()
        }
        setWebSocketMessages(prev => [...prev, msg])
        setResponse(prev => prev + `\n[${msg.time}] Received: ${event.data}`)
      }

      wsRef.current.onclose = () => {
        setWebsocketConnected(false)
        setResponse(prev => prev + `\n[${new Date().toLocaleTimeString()}] Connection closed`)
      }

      wsRef.current.onerror = (error) => {
        setResponse(prev => prev + `\n[${new Date().toLocaleTimeString()}] Error: WebSocket error occurred`)
      }
    } catch (error) {
      setResponse(`Error connecting to WebSocket: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const sendWebSocketMessage = () => {
    if (wsRef.current && websocketConnected && websocketMessage.trim()) {
      wsRef.current.send(replaceVariables(websocketMessage))
      const msg = {
        type: 'sent' as const,
        message: replaceVariables(websocketMessage),
        time: new Date().toLocaleTimeString()
      }
      setWebSocketMessages(prev => [...prev, msg])
      setResponse(prev => prev + `\n[${msg.time}] Sent: ${websocketMessage}`)
      setWebsocketMessage('')
    }
  }

  const disconnectWebSocket = () => {
    if (wsRef.current) {
      wsRef.current.close()
      setWebsocketConnected(false)
    }
  }

  const replayRequest = (item: RequestHistory) => {
    setMethod(item.method as 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH')
    setUrl(item.url)
    setHeaders(item.headers)
    setBody(item.body)
    setActiveTab('rest')
    setShowHistory(false)
  }

  useEffect(() => {
    loadHistory()
    loadEnvironments()
  }, [loadHistory, loadEnvironments])

  const renderResponse = () => {
    if (!response) {
      return <EmptyState
        icon="📡"
        title="No Response Yet"
        description="Send a request to see the response here"
      />
    }

    if (responseView === 'tree') {
      try {
        const json = JSON.parse(response)
        return (
          <div className="p-4 overflow-auto h-full bg-gray-900 text-white font-mono text-sm">
            <JsonNode key="root" key="root" value={json} depth={0} isLast={true} />
          </div>
        )
      } catch {
        return <div className="p-4 text-red-400">Invalid JSON - cannot display as tree</div>
      }
    }

    return (
      <Editor
        height="100%"
        defaultLanguage={responseView === 'json' ? 'json' : 'text'}
        value={response}
        options={{
          theme: 'vs-dark',
          minimap: { enabled: false },
          readOnly: true,
          wordWrap: 'on',
        }}
      />
    )
  }

  return (
    <div className="flex flex-col h-full bg-gray-900 text-white">
      <div className="bg-gray-800 p-3 border-b border-gray-700 flex justify-between items-center">
        <h1 className="text-xl font-bold flex items-center gap-2">
          <span>🔌</span> API Tester
        </h1>
        <div className="flex space-x-2">
          <button
            className={`px-3 py-1.5 rounded text-sm ${showEnvironment ? 'bg-blue-600' : 'bg-gray-700 hover:bg-gray-600'}`}
            onClick={() => setShowEnvironment(!showEnvironment)}
          >
            🌍 Env
          </button>
          <button
            className={`px-3 py-1.5 rounded text-sm ${showHistory ? 'bg-blue-600' : 'bg-gray-700 hover:bg-gray-600'}`}
            onClick={() => setShowHistory(!showHistory)}
          >
            📜 History
          </button>
        </div>
      </div>

      {showEnvironment && (
        <div className="bg-gray-800 border-b border-gray-700 p-3">
          <div className="flex justify-between items-center mb-2">
            <h3 className="font-semibold text-sm">Environment Variables</h3>
            <button
              className="bg-blue-600 hover:bg-blue-700 rounded px-3 py-1 text-sm"
              onClick={saveEnvironment}
            >
              + Save Current
            </button>
          </div>
          <div className="flex gap-4">
            <div className="w-48 border-r border-gray-700 pr-4">
              <div className="text-xs text-gray-400 mb-2">Saved Environments</div>
              {environments.length === 0 ? (
                <div className="text-xs text-gray-500">No saved environments</div>
              ) : (
                <div className="space-y-1">
                  {environments.map(env => (
                    <div
                      key={env.id}
                      className={`flex justify-between items-center p-2 rounded text-sm cursor-pointer ${activeEnvId === env.id ? 'bg-blue-600' : 'bg-gray-700 hover:bg-gray-600'}`}
                    >
                      <span onClick={() => selectEnvironment(env)} className="flex-1 truncate">
                        {env.name}
                      </span>
                      <button
                        className="text-red-400 hover:text-red-300 ml-2"
                        onClick={(e) => {
                          e.stopPropagation()
                          deleteEnvironment(env.id)
                        }}
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="flex-1">
              <div className="text-xs text-gray-400 mb-2">Variables (JSON)</div>
              <div className="h-32">
                <Editor
                  height="100%"
                  defaultLanguage="json"
                  value={environmentVariables}
                  onChange={(value) => setEnvironmentVariables(value || '')}
                  options={{
                    theme: 'vs-dark',
                    minimap: { enabled: false },
                    fontSize: 12,
                  }}
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {showHistory && (
        <div className="bg-gray-800 border-b border-gray-700 p-3 max-h-48 overflow-y-auto">
          <h3 className="font-semibold text-sm mb-2">Request History</h3>
          {history.length === 0 ? (
            <div className="text-sm text-gray-400">No requests yet</div>
          ) : (
            <div className="space-y-2">
              {history.slice(0, 10).map(item => (
                <div
                  key={item.id}
                  className="bg-gray-700 p-2 rounded flex justify-between items-center hover:bg-gray-600 cursor-pointer"
                  onClick={() => replayRequest(item)}
                >
                  <div className="flex items-center gap-2 flex-1 min-w-0">
                    <span className={`text-xs px-2 py-0.5 rounded font-mono ${
                      item.method === 'GET' ? 'bg-green-600' :
                      item.method === 'POST' ? 'bg-blue-600' :
                      item.method === 'PUT' ? 'bg-yellow-600' :
                      item.method === 'DELETE' ? 'bg-red-600' :
                      'bg-gray-600'
                    }`}>
                      {item.method}
                    </span>
                    <span className="truncate text-sm">{item.url}</span>
                  </div>
                  <span className="text-xs text-gray-400 ml-2">
                    {new Date(item.timestamp).toLocaleTimeString()}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="flex border-b border-gray-700 bg-gray-800">
        {(['rest', 'graphql', 'websocket'] as const).map(tab => (
          <button
            key={tab}
            className={`px-4 py-2 text-sm font-medium ${activeTab === tab ? 'bg-gray-700 border-b-2 border-blue-500' : 'bg-gray-800 hover:bg-gray-700'}`}
            onClick={() => setActiveTab(tab)}
          >
            {tab === 'rest' ? 'REST' : tab === 'graphql' ? 'GraphQL' : 'WebSocket'}
          </button>
        ))}
      </div>

      <div className="flex flex-1 overflow-hidden">
        <div className="w-1/2 border-r border-gray-700 flex flex-col">
          {activeTab === 'rest' && (
            <>
              <div className="p-3 border-b border-gray-700">
                <div className="flex items-center gap-2">
                  <select
                    className="bg-gray-700 border border-gray-600 rounded px-2 py-1.5 text-sm"
                    value={method}
                    onChange={(e) => setMethod(e.target.value)}
                  >
                    <option value="GET">GET</option>
                    <option value="POST">POST</option>
                    <option value="PUT">PUT</option>
                    <option value="DELETE">DELETE</option>
                    <option value="PATCH">PATCH</option>
                  </select>
                  <input
                    type="text"
                    className="flex-1 bg-gray-700 border border-gray-600 rounded px-2 py-1.5 text-sm"
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                    placeholder="Enter URL (e.g., {{baseUrl}}/api/users)"
                  />
                  <button
                    className="bg-blue-600 hover:bg-blue-700 disabled:bg-gray-600 rounded px-4 py-1.5 text-sm font-medium flex items-center gap-2"
                    onClick={sendRestRequest}
                    disabled={loading}
                  >
                    {loading && <span className="animate-spin">⏳</span>}
                    {loading ? 'Sending...' : 'Send'}
                  </button>
                </div>
              </div>

              <div className="border-b border-gray-700 p-2 flex gap-2">
                {(['headers', 'body', 'params'] as const).map(tab => (
                  <button
                    key={tab}
                    className={`px-3 py-1 rounded text-sm ${activeEditorTab === tab ? 'bg-gray-700' : 'bg-gray-800 hover:bg-gray-700'}`}
                    onClick={() => setActiveEditorTab(tab)}
                  >
                    {tab.charAt(0).toUpperCase() + tab.slice(1)}
                  </button>
                ))}
              </div>

              <div className="flex-1 overflow-hidden">
                {activeEditorTab === 'headers' && (
                  <Editor
                    height="100%"
                    defaultLanguage="json"
                    value={headers}
                    onChange={(value) => setHeaders(value || '')}
                    options={{ theme: 'vs-dark', minimap: { enabled: false } }}
                  />
                )}
                {activeEditorTab === 'body' && (
                  <Editor
                    height="100%"
                    defaultLanguage="json"
                    value={body}
                    onChange={(value) => setBody(value || '')}
                    options={{ theme: 'vs-dark', minimap: { enabled: false } }}
                  />
                )}
                {activeEditorTab === 'params' && (
                  <div className="p-4 text-gray-400 text-sm">
                    Query parameters will be auto-parsed from URL
                  </div>
                )}
              </div>
            </>
          )}

          {activeTab === 'graphql' && (
            <>
              <div className="p-3 border-b border-gray-700">
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    className="flex-1 bg-gray-700 border border-gray-600 rounded px-2 py-1.5 text-sm"
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                    placeholder="GraphQL Endpoint (e.g., https://api.example.com/graphql)"
                  />
                  <button
                    className="bg-blue-600 hover:bg-blue-700 disabled:bg-gray-600 rounded px-4 py-1.5 text-sm font-medium flex items-center gap-2"
                    onClick={sendGraphqlRequest}
                    disabled={loading}
                  >
                    {loading && <span className="animate-spin">⏳</span>}
                    {loading ? 'Sending...' : 'Send'}
                  </button>
                </div>
              </div>

              <div className="flex-1 flex flex-col overflow-hidden">
                <div className="border-b border-gray-700 p-2 flex gap-2">
                  <button className="px-3 py-1 rounded text-sm bg-gray-700">Query</button>
                  <button className="px-3 py-1 rounded text-sm bg-gray-800 hover:bg-gray-700">Headers</button>
                  <button className="px-3 py-1 rounded text-sm bg-gray-800 hover:bg-gray-700">Variables</button>
                </div>
                <div className="flex-1 overflow-hidden">
                  <Editor
                    height="100%"
                    defaultLanguage="json"
                    value={graphqlQuery}
                    onChange={(value) => setGraphqlQuery(value || '')}
                    options={{ theme: 'vs-dark', minimap: { enabled: false } }}
                  />
                </div>
              </div>
            </>
          )}

          {activeTab === 'websocket' && (
            <>
              <div className="p-3 border-b border-gray-700">
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    className="flex-1 bg-gray-700 border border-gray-600 rounded px-2 py-1.5 text-sm"
                    value={websocketUrl}
                    onChange={(e) => setWebsocketUrl(e.target.value)}
                    placeholder="WebSocket URL (e.g., wss://echo.websocket.org)"
                  />
                  <button
                    className={`rounded px-4 py-1.5 text-sm font-medium ${websocketConnected ? 'bg-red-600 hover:bg-red-700' : 'bg-green-600 hover:bg-green-700'}`}
                    onClick={websocketConnected ? disconnectWebSocket : connectWebSocket}
                  >
                    {websocketConnected ? 'Disconnect' : 'Connect'}
                  </button>
                </div>
              </div>

              <div className="p-3 border-b border-gray-700">
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    className="flex-1 bg-gray-700 border border-gray-600 rounded px-2 py-1.5 text-sm"
                    value={websocketMessage}
                    onChange={(e) => setWebsocketMessage(e.target.value)}
                    placeholder="Message to send"
                    disabled={!websocketConnected}
                  />
                  <button
                    className="bg-blue-600 hover:bg-blue-700 disabled:bg-gray-600 rounded px-4 py-1.5 text-sm"
                    onClick={sendWebSocketMessage}
                    disabled={!websocketConnected}
                  >
                    Send
                  </button>
                </div>
              </div>

              <div className="flex-1 overflow-hidden p-4">
                {webSocketMessages.length === 0 ? (
                  <EmptyState
                    icon="📡"
                    title="WebSocket Console"
                    description="Connect and send messages to see them here"
                  />
                ) : (
                  <div className="h-full overflow-auto font-mono text-sm">
                    {webSocketMessages.map((msg, i) => (
                      <div key={i} className={`mb-1 ${msg.type === 'sent' ? 'text-green-400' : 'text-blue-400'}`}>
                        <span className="text-gray-500">[{msg.time}]</span>{' '}
                        {msg.type === 'sent' ? '→' : '←'} {msg.message}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        <div className="w-1/2 flex flex-col">
          <div className="p-3 border-b border-gray-700 flex justify-between items-center">
            <h3 className="font-semibold text-sm">Response</h3>
            <div className="flex items-center gap-4">
              {responseStatus && (
                <span className={`text-sm px-2 py-0.5 rounded ${
                  responseStatus >= 200 && responseStatus < 300 ? 'bg-green-600' :
                  responseStatus >= 400 ? 'bg-red-600' : 'bg-yellow-600'
                }`}>
                  {responseStatus}
                </span>
              )}
              {responseTime && (
                <span className="text-sm text-gray-400">{responseTime}ms</span>
              )}
              <div className="flex gap-1">
                {(['json', 'tree', 'raw'] as const).map(view => (
                  <button
                    key={view}
                    className={`px-2 py-1 rounded text-xs ${responseView === view ? 'bg-gray-700' : 'bg-gray-800 hover:bg-gray-700'}`}
                    onClick={() => setResponseView(view)}
                  >
                    {view === 'tree' ? '🌳' : view.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div className="flex-1 overflow-hidden">
            {loading ? (
              <div className="flex items-center justify-center h-full">
                <div className="text-center">
                  <div className="animate-spin text-4xl mb-2">⏳</div>
                  <div className="text-gray-400">Sending request...</div>
                </div>
              </div>
            ) : renderResponse()}
          </div>
        </div>
      </div>
    </div>
  )
}

export default App