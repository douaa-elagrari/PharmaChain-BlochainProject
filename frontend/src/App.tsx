import { Route, Routes } from "react-router-dom";
import { Layout } from "./components/Layout";
import { Toasts } from "./components/ui";
import { IS_DEPLOYED, IS_LOCAL } from "./lib/chain";
import { useBlock } from "./lib/state";
import Overview from "./pages/Overview";
import Verify from "./pages/Verify";
import Batches from "./pages/Batches";
import Manufacture from "./pages/Manufacture";
import Inventory from "./pages/Inventory";
import Dispense from "./pages/Dispense";
import Regulator from "./pages/Regulator";
import Labels from "./pages/Labels";

const ON_LOOPBACK = ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname);
const IS_PRIVATE_LAN = /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(window.location.hostname);

function Offline() {
  // A hosted site (Vercel, Netlify…) built while deployment.json still pointed at the laptop's local chain.
  if (IS_DEPLOYED && IS_LOCAL && !ON_LOOPBACK && !IS_PRIVATE_LAN) {
    return (
      <div className="gate">
        <h2>This website is connected to a local test blockchain</h2>
        <p>It was built for the demo blockchain that runs on the developer's laptop, which this site can't reach.</p>
        <p>To put it online, deploy the contract to a public network first, then rebuild the site:</p>
        <pre className="code">npm run deploy:sepolia{"\n"}git add frontend/src/contracts/deployment.sepolia.json{"\n"}git commit -m "Deploy to Sepolia" && git push</pre>
        <p className="muted">The deploy writes <code>frontend/src/contracts/deployment.sepolia.json</code>, which hosted copies of the site use; the hosting service rebuilds on push.</p>
      </div>
    );
  }
  return (
    <div className="gate">
      <h2>{IS_DEPLOYED ? "Can't reach the blockchain node" : "Contract not deployed yet"}</h2>
      <p>Start everything with one command from the project root:</p>
      <pre className="code">npm run demo</pre>
      <p className="muted">or step by step: <code>npm run chain</code>, then <code>npm run deploy:local &amp;&amp; npm run seed</code>, then <code>npm run frontend</code>.</p>
    </div>
  );
}

export default function App() {
  const { online, block, checked } = useBlock();
  return (
    <>
      <Routes>
        <Route path="/labels/:batchId" element={<Labels />} />
        <Route
          path="*"
          element={
            <Layout>
              {!checked && IS_DEPLOYED ? (
                <div className="loading"><span className="spinner" /> Connecting to the blockchain…</div>
              ) : !IS_DEPLOYED || (!online && block === 0) ? (
                <Offline />
              ) : (
                <Routes>
                  <Route path="/" element={<Overview />} />
                  <Route path="/verify" element={<Verify />} />
                  <Route path="/batches" element={<Batches />} />
                  <Route path="/manufacture" element={<Manufacture />} />
                  <Route path="/inventory" element={<Inventory />} />
                  <Route path="/dispense" element={<Dispense />} />
                  <Route path="/regulator" element={<Regulator />} />
                  <Route path="*" element={<Overview />} />
                </Routes>
              )}
            </Layout>
          }
        />
      </Routes>
      <Toasts />
    </>
  );
}
